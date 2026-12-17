import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).with_name('packing_scan_paddle.py')
NUMBER = {'kind': 'number', 'x': .6, 'y': .2, 'width': .2, 'height': .1}
SHIP = {'kind': 'ship', 'x': .1, 'y': .2, 'width': .4, 'height': .3}


class PaddleScanTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(HELPER.is_file(), 'Paddle scanner helper is missing')
        spec = importlib.util.spec_from_file_location('packing_scan_paddle', HELPER)
        self.scan = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.scan)

    def test_regions_reject_unknown_duplicate_nonfinite_and_outside_areas(self):
        self.assertEqual(self.scan.parse_regions(json.dumps([NUMBER, SHIP])), [NUMBER, SHIP])
        table = dict(SHIP, kind='table')
        self.assertEqual(self.scan.parse_regions(json.dumps([NUMBER, table])), [NUMBER, table])
        for invalid in [[], [NUMBER, NUMBER], [dict(NUMBER, kind='other')],
                        [dict(NUMBER, extra=True)], [dict(NUMBER, width=True)],
                        [dict(NUMBER, x=1)], [dict(NUMBER, height=0)],
                        [dict(NUMBER, x=float('nan'))], [dict(NUMBER, x=10**1000)]]:
            with self.subTest(invalid=invalid), self.assertRaises(self.scan.ScanError):
                self.scan.parse_regions(json.dumps(invalid))

    def test_crop_boxes_map_to_page_with_resize_and_clip_at_crop_bounds(self):
        # Original crop is 400x200 at (100, 200), resized to 200x100 for OCR.
        result = {'rec_texts': ['  PO\t20\x00\n', 'ACME'], 'rec_scores': [.94, .83],
                  'rec_boxes': [[10, 5, 90, 30], [-3, 70, 210, 110]]}
        self.assertEqual(self.scan.result_lines(result, (100, 200, 500, 400), (200, 100), (1000, 500)), [
            {'text': 'PO 20', 'confidence': .94, 'x': .12, 'y': .42, 'width': .16, 'height': .1},
            {'text': 'ACME', 'confidence': .83, 'x': .1, 'y': .68, 'width': .4, 'height': .12},
        ])
        result['rec_scores'][0] = float('nan')
        with self.assertRaises(self.scan.ScanError):
            self.scan.result_lines(result, (100, 200, 500, 400), (200, 100), (1000, 500))

    def test_cli_rejects_disguised_pdf_without_leaking_text_or_path(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory, 'private-customer-name.pdf')
            path.write_bytes(b'private-customer-text')
            failed = subprocess.run([sys.executable, '-B', str(HELPER), 'scan', str(path),
                                     'application/pdf', '1', json.dumps([NUMBER])], capture_output=True)
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(failed.stdout, b'')
        self.assertTrue(failed.stderr.startswith(b'PACKING_SCAN_ERROR: '))
        self.assertNotIn(b'private-customer', failed.stderr)

    def test_runtime_fails_closed_when_baked_models_are_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            env = {**os.environ, 'PADDLE_PDX_CACHE_HOME': directory}
            failed = subprocess.run([sys.executable, '-B', str(HELPER), 'smoke'],
                                    env=env, capture_output=True)
            self.assertEqual(list(Path(directory).iterdir()), [])
        self.assertEqual(failed.returncode, 1)
        self.assertEqual(failed.stdout, b'')
        self.assertIn(b'Cached PaddleOCR models are missing or incomplete.', failed.stderr)


if __name__ == '__main__':
    unittest.main()
