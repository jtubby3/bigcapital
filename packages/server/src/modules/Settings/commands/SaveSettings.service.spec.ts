import { SaveSettingsService } from './SaveSettings.service';
import { MetableConfig } from '@/modules/Metable/MetableConfig';
import { SettingsOptions } from '@/constants/metable-options';
import { SettingsStore } from '../SettingsStore';

describe('Customer row height setting', () => {
  it('accepts and persists the customer table_size preference', async () => {
    const store = {
      config: new MetableConfig(SettingsOptions),
      set: jest.fn(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    const service = new SaveSettingsService(
      () => store as unknown as SettingsStore,
    );
    const option = { group: 'customers', key: 'table_size', value: 'small' };
    await service.saveSettings({ options: [option] });
    expect(store.set).toHaveBeenCalledWith(option);
    expect(store.save).toHaveBeenCalledTimes(1);
  });
});
