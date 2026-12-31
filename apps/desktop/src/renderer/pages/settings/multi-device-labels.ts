import type { DeviceGrantView } from '@hi-harness/contracts';

// Hardware identifiers from https://api.ipsw.me/v4/devices. Match exact IDs only:
// the numbers are not product generations, and regional variants can have different IDs.
const appleModels = new Map<string, string>([
  ['iPhone8,1', 'iPhone 6s'],
  ['iPhone8,2', 'iPhone 6s Plus'],
  ['iPhone8,4', 'iPhone SE'],
  ['iPhone9,1', 'iPhone 7'],
  ['iPhone9,2', 'iPhone 7 Plus'],
  ['iPhone9,3', 'iPhone 7'],
  ['iPhone9,4', 'iPhone 7 Plus'],
  ['iPhone10,1', 'iPhone 8'],
  ['iPhone10,2', 'iPhone 8 Plus'],
  ['iPhone10,3', 'iPhone X'],
  ['iPhone10,4', 'iPhone 8'],
  ['iPhone10,5', 'iPhone 8 Plus'],
  ['iPhone10,6', 'iPhone X'],
  ['iPhone11,2', 'iPhone XS'],
  ['iPhone11,4', 'iPhone XS Max'],
  ['iPhone11,6', 'iPhone XS Max'],
  ['iPhone11,8', 'iPhone XR'],
  ['iPhone12,1', 'iPhone 11'],
  ['iPhone12,3', 'iPhone 11 Pro'],
  ['iPhone12,5', 'iPhone 11 Pro Max'],
  ['iPhone12,8', 'iPhone SE (2020)'],
  ['iPhone13,1', 'iPhone 12 mini'],
  ['iPhone13,2', 'iPhone 12'],
  ['iPhone13,3', 'iPhone 12 Pro'],
  ['iPhone13,4', 'iPhone 12 Pro Max'],
  ['iPhone14,2', 'iPhone 13 Pro'],
  ['iPhone14,3', 'iPhone 13 Pro Max'],
  ['iPhone14,4', 'iPhone 13 mini'],
  ['iPhone14,5', 'iPhone 13'],
  ['iPhone14,6', 'iPhone SE (2022)'],
  ['iPhone14,7', 'iPhone 14'],
  ['iPhone14,8', 'iPhone 14 Plus'],
  ['iPhone15,2', 'iPhone 14 Pro'],
  ['iPhone15,3', 'iPhone 14 Pro Max'],
  ['iPhone15,4', 'iPhone 15'],
  ['iPhone15,5', 'iPhone 15 Plus'],
  ['iPhone16,1', 'iPhone 15 Pro'],
  ['iPhone16,2', 'iPhone 15 Pro Max'],
  ['iPhone17,1', 'iPhone 16 Pro'],
  ['iPhone17,2', 'iPhone 16 Pro Max'],
  ['iPhone17,3', 'iPhone 16'],
  ['iPhone17,4', 'iPhone 16 Plus'],
  ['iPhone17,5', 'iPhone 16e'],
  ['iPhone18,1', 'iPhone 17 Pro'],
  ['iPhone18,2', 'iPhone 17 Pro Max'],
  ['iPhone18,3', 'iPhone 17'],
  ['iPhone18,4', 'iPhone Air'],
  ['iPhone18,5', 'iPhone 17e'],
  ['iPhone19,2', 'iPhone 18 Pro'],
  ['iPhone19,3', 'iPhone 18 Pro Max'],
  ['iPhone19,4', 'iPhone Duo'],
  ['iPhone19,7', 'iPhone 18 Pro Max'],

  ['iPad5,1', 'iPad mini 4'],
  ['iPad5,2', 'iPad mini 4'],
  ['iPad5,3', 'iPad Air 2'],
  ['iPad5,4', 'iPad Air 2'],
  ['iPad6,3', 'iPad Pro 9.7″'],
  ['iPad6,4', 'iPad Pro 9.7″'],
  ['iPad6,7', 'iPad Pro 12.9″ (2015)'],
  ['iPad6,8', 'iPad Pro 12.9″ (2015)'],
  ['iPad6,11', 'iPad 5'],
  ['iPad6,12', 'iPad 5'],
  ['iPad7,1', 'iPad Pro 12.9″ (2017)'],
  ['iPad7,2', 'iPad Pro 12.9″ (2017)'],
  ['iPad7,3', 'iPad Pro 10.5″'],
  ['iPad7,4', 'iPad Pro 10.5″'],
  ['iPad7,5', 'iPad 6'],
  ['iPad7,6', 'iPad 6'],
  ['iPad7,11', 'iPad 7'],
  ['iPad7,12', 'iPad 7'],
  ['iPad8,1', 'iPad Pro 11″ (2018)'],
  ['iPad8,2', 'iPad Pro 11″ (2018)'],
  ['iPad8,3', 'iPad Pro 11″ (2018)'],
  ['iPad8,4', 'iPad Pro 11″ (2018)'],
  ['iPad8,5', 'iPad Pro 12.9″ (2018)'],
  ['iPad8,6', 'iPad Pro 12.9″ (2018)'],
  ['iPad8,7', 'iPad Pro 12.9″ (2018)'],
  ['iPad8,8', 'iPad Pro 12.9″ (2018)'],
  ['iPad8,9', 'iPad Pro 11″ (2020)'],
  ['iPad8,10', 'iPad Pro 11″ (2020)'],
  ['iPad8,11', 'iPad Pro 12.9″ (2020)'],
  ['iPad8,12', 'iPad Pro 12.9″ (2020)'],
  ['iPad11,1', 'iPad mini 5'],
  ['iPad11,2', 'iPad mini 5'],
  ['iPad11,3', 'iPad Air 3'],
  ['iPad11,4', 'iPad Air 3'],
  ['iPad11,6', 'iPad 8'],
  ['iPad11,7', 'iPad 8'],
  ['iPad12,1', 'iPad 9'],
  ['iPad12,2', 'iPad 9'],
  ['iPad13,1', 'iPad Air 4'],
  ['iPad13,2', 'iPad Air 4'],
  ['iPad13,4', 'iPad Pro 11″ (M1)'],
  ['iPad13,5', 'iPad Pro 11″ (M1)'],
  ['iPad13,6', 'iPad Pro 11″ (M1)'],
  ['iPad13,7', 'iPad Pro 11″ (M1)'],
  ['iPad13,8', 'iPad Pro 12.9″ (M1)'],
  ['iPad13,9', 'iPad Pro 12.9″ (M1)'],
  ['iPad13,10', 'iPad Pro 12.9″ (M1)'],
  ['iPad13,11', 'iPad Pro 12.9″ (M1)'],
  ['iPad13,16', 'iPad Air (M1)'],
  ['iPad13,17', 'iPad Air (M1)'],
  ['iPad13,18', 'iPad 10'],
  ['iPad13,19', 'iPad 10'],
  ['iPad14,1', 'iPad mini 6'],
  ['iPad14,2', 'iPad mini 6'],
  ['iPad14,3', 'iPad Pro 11″ (M2)'],
  ['iPad14,4', 'iPad Pro 11″ (M2)'],
  ['iPad14,5', 'iPad Pro 12.9″ (M2)'],
  ['iPad14,6', 'iPad Pro 12.9″ (M2)'],
  ['iPad14,8', 'iPad Air 11″ (M2)'],
  ['iPad14,9', 'iPad Air 11″ (M2)'],
  ['iPad14,10', 'iPad Air 13″ (M2)'],
  ['iPad14,11', 'iPad Air 13″ (M2)'],
  ['iPad15,3', 'iPad Air 11″ (M3)'],
  ['iPad15,4', 'iPad Air 11″ (M3)'],
  ['iPad15,5', 'iPad Air 13″ (M3)'],
  ['iPad15,6', 'iPad Air 13″ (M3)'],
  ['iPad15,7', 'iPad (A16)'],
  ['iPad15,8', 'iPad (A16)'],
  ['iPad16,1', 'iPad mini (A17 Pro)'],
  ['iPad16,2', 'iPad mini (A17 Pro)'],
  ['iPad16,3', 'iPad Pro 11″ (M4)'],
  ['iPad16,4', 'iPad Pro 11″ (M4)'],
  ['iPad16,5', 'iPad Pro 13″ (M4)'],
  ['iPad16,6', 'iPad Pro 13″ (M4)'],
  ['iPad16,8', 'iPad Air 11″ (M4)'],
  ['iPad16,9', 'iPad Air 11″ (M4)'],
  ['iPad16,10', 'iPad Air 13″ (M4)'],
  ['iPad16,11', 'iPad Air 13″ (M4)'],
  ['iPad17,1', 'iPad Pro 11″ (M5)'],
  ['iPad17,2', 'iPad Pro 11″ (M5)'],
  ['iPad17,3', 'iPad Pro 13″ (M5)'],
  ['iPad17,4', 'iPad Pro 13″ (M5)'],
  ['iPad19,1', 'iPad mini (A20 Pro)'],
  ['iPad19,2', 'iPad mini (A20 Pro)'],
]);

export function deviceLabels(
  device: Pick<DeviceGrantView, 'alias' | 'deviceName' | 'deviceModel'>,
) {
  // Some clients report the identifier as the name, with or without a separate model.
  const fromName = appleModels.get(device.deviceName);
  const name = device.alias || fromName || device.deviceName;
  const model = device.deviceModel
    ? (appleModels.get(device.deviceModel) ?? device.deviceModel)
    : fromName;
  return { name, model: model === name ? undefined : model };
}

// Only identical iOS labels need a suffix to distinguish notification recipients.
export function labeledDevices<
  T extends Pick<DeviceGrantView, 'deviceId' | 'deviceName' | 'platform'>,
>(devices: T[]) {
  const counts = new Map<string, number>();
  const rows = devices.map((device) => {
    const { name, model } = deviceLabels(device);
    const label = model ? name + ' · ' + model : name;
    if (device.platform === 'ios') counts.set(label, (counts.get(label) ?? 0) + 1);
    return { device, label };
  });
  for (const row of rows) {
    if (row.device.platform === 'ios' && (counts.get(row.label) ?? 0) > 1)
      row.label += ' · ' + row.device.deviceId.slice(-6);
  }
  return rows;
}
