"""CPU PaddleOCR for bounded packing-slip crops, using models baked into the image."""
import json
import math
import os
from pathlib import Path
import resource
import sys
import tempfile

from packing_scan_linux import ScanError, box, fail, image_dimensions, pdf_count, render, selection


MODEL_NAMES = ('PP-OCRv5_mobile_det', 'en_PP-OCRv5_mobile_rec')
DEFAULT_CACHE = '/opt/packing-paddle/cache'
MAX_CROP_EDGE = 2800
MAX_LINES = 128
MAX_LINE_LENGTH = 256
MAX_OUTPUT = 256 * 1024


def parse_regions(value):
    message = 'Invalid PaddleOCR crop regions.'
    if len(value) > 2048:
        fail(message)
    try:
        regions = json.loads(value)
    except (ValueError, RecursionError):
        fail(message)
    if not isinstance(regions, list) or not 1 <= len(regions) <= 2:
        fail(message)
    seen = set()
    fields = ('x', 'y', 'width', 'height')
    for region in regions:
        if not isinstance(region, dict) or set(region) != {'kind', *fields}:
            fail(message)
        kind = region['kind']
        if kind not in ('number', 'ship', 'table') or kind in seen:
            fail(message)
        x, y, width, height = (region[key] for key in fields)
        if (any(type(n) not in (int, float) or not 0 <= n <= 1 for n in (x, y, width, height))
                or x >= 1 or y >= 1 or not width or not height or x + width > 1 or y + height > 1):
            fail(message)
        seen.add(kind)
    return regions


def cached_models(cache):
    dirs = [cache / 'official_models' / name for name in MODEL_NAMES]

    def present(path):
        return path.is_file() and path.stat().st_size > 0

    for path in dirs:
        if not (present(path / 'inference.yml') and present(path / 'inference.pdiparams')
                and any(present(path / model) for model in ('inference.json', 'inference.pdmodel'))):
            fail('Cached PaddleOCR models are missing or incomplete.')
    return [str(path.resolve(strict=True)) for path in dirs]


def build_ocr(cache, scratch=None):
    if scratch is None:
        det_dir = rec_dir = None
        os.environ['PADDLE_PDX_CACHE_HOME'] = str(cache)
    else:
        det_dir, rec_dir = cached_models(cache)
        os.environ.update(PADDLE_PDX_CACHE_HOME=str(scratch / 'paddlex'),
                          XDG_CACHE_HOME=str(scratch / 'cache'))
    os.environ.update(PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK='True', OMP_NUM_THREADS='2',
                      OPENBLAS_NUM_THREADS='2', MKL_NUM_THREADS='2')

    import cv2
    from paddleocr import PaddleOCR

    cv2.setNumThreads(2)
    return PaddleOCR(text_detection_model_name=MODEL_NAMES[0], text_detection_model_dir=det_dir,
                     text_recognition_model_name=MODEL_NAMES[1], text_recognition_model_dir=rec_dir,
                     use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False,
                     enable_mkldnn=False, cpu_threads=2, device='cpu')


def source_page(filename, mime, page_arg, directory):
    path = Path(filename).resolve(strict=True)
    if not path.is_file() or not 0 < path.stat().st_size <= 25 * 1024 * 1024:
        fail('Document must be between 1 byte and 25 MiB.')
    is_pdf = mime == 'application/pdf'
    if is_pdf:
        with path.open('rb') as source:
            if source.read(5) != b'%PDF-':
                fail('Invalid PDF data.')
        count = pdf_count(path)
    else:
        image_dimensions(path, mime)
        count = 1
    pages = selection(page_arg, count)
    if len(pages) != 1:
        fail('Invalid page number.')
    page = pages[0]
    return page, render(path, page, directory) if is_pdf else path


def result_lines(result, bounds, crop_size, page_size):
    texts, scores, boxes = (result[key] for key in ('rec_texts', 'rec_scores', 'rec_boxes'))
    message = 'PaddleOCR returned invalid recognition data.'
    if not len(texts) == len(scores) == len(boxes) <= MAX_LINES:
        fail(message)
    x0, y0, x1, y1 = bounds
    width, height = crop_size
    scale_x, scale_y = (x1 - x0) / width, (y1 - y0) / height
    lines = []
    for raw_text, raw_score, rect in zip(texts, scores, boxes):
        if not isinstance(raw_text, str) or len(raw_text) > MAX_LINE_LENGTH:
            fail(message)
        text = ' '.join(''.join(c for c in raw_text if c.isprintable() or c.isspace()).split())
        left, top, right, bottom = map(float, rect)
        score = float(raw_score)
        if not all(math.isfinite(v) for v in (left, top, right, bottom, score)) or not 0 <= score <= 1:
            fail(message)
        left, top, right, bottom = max(0, left), max(0, top), min(width, right), min(height, bottom)
        if text and left < right and top < bottom:
            lines.append(box(text, x0 + left * scale_x, y0 + top * scale_y,
                             (right - left) * scale_x, (bottom - top) * scale_y, score, *page_size))
    return lines


def scan(cache, scratch, filename, mime, page_arg, regions_json):
    regions = parse_regions(regions_json)
    page, image = source_page(filename, mime, page_arg, scratch)
    ocr = build_ocr(cache, scratch)
    from PIL import Image

    result = {'page': page, 'number': [], 'ship': []}
    with Image.open(image) as source:
        width, height = source.size
        for region in regions:
            x, y, w, h = (region[key] for key in ('x', 'y', 'width', 'height'))
            left, top = int(width * x), int(height * y)
            right = max(left + 1, int(width * (x + w)))
            bottom = max(top + 1, int(height * (y + h)))
            bounds = (left, top, right, bottom)
            crop = source.crop(bounds).convert('RGB')
            crop.thumbnail((MAX_CROP_EDGE, MAX_CROP_EDGE), Image.Resampling.LANCZOS)
            crop_path = str(scratch / (region['kind'] + '.png'))
            crop.save(crop_path)
            prediction, = ocr.predict(crop_path)
            result[region['kind']] = result_lines(prediction, bounds, crop.size, source.size)
    return result


def main(args):
    cache = Path(os.environ.get('PADDLE_PDX_CACHE_HOME', DEFAULT_CACHE)).resolve()
    if args == ['preload']:
        build_ocr(cache)
        cached_models(cache)
        return {'available': True}
    with tempfile.TemporaryDirectory(prefix='bigcapital-packing-paddle-', dir='/tmp') as directory:
        scratch = Path(directory)
        if args == ['smoke']:
            ocr = build_ocr(cache, scratch)
            from PIL import Image

            sample = scratch / 'smoke.png'
            Image.new('RGB', (128, 128), 'white').save(sample)
            prediction, = ocr.predict(str(sample))
            result_lines(prediction, (0, 0, 128, 128), (128, 128), (128, 128))
            return {'available': True}
        if len(args) == 5 and args[0] == 'scan':
            return scan(cache, scratch, *args[1:])
    fail('Unsupported operation or missing PaddleOCR crop arguments.')


if __name__ == '__main__':
    os.umask(0o077)
    os.environ['TMPDIR'] = '/tmp'
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    # Paddle's C++ and Python loggers share these descriptors with our result.
    with os.fdopen(os.dup(1), 'w', encoding='utf-8') as output, os.fdopen(os.dup(2), 'w', encoding='utf-8') as errors:
        args = sys.argv[1:]
        if args == ['preload']:
            os.dup2(2, 1)
        else:
            with open(os.devnull, 'wb') as quiet:
                os.dup2(quiet.fileno(), 1)
                os.dup2(quiet.fileno(), 2)
        try:
            encoded = json.dumps(main(args), ensure_ascii=False, allow_nan=False)
            if len(encoded.encode('utf-8')) + 1 > MAX_OUTPUT:
                fail('PaddleOCR output exceeds the limit.')
            print(encoded, file=output)
        except ScanError as error:
            print('PACKING_SCAN_ERROR: ' + str(error), file=errors)
            sys.exit(1)
        except Exception:
            print('PACKING_SCAN_ERROR: PaddleOCR crop processing failed.', file=errors)
            sys.exit(1)
