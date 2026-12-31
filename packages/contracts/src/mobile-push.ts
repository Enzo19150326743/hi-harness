import { z } from 'zod';

export const mobileNoticeKinds = ['speak', 'progress', 'todo'] as const;
export type MobileNoticeKind = (typeof mobileNoticeKinds)[number];
const timing = z.enum(['off', 'normal', 'urgent']);
export const mobileReminderDeviceLimit = 64;
export const MobileReminderSettingsSchema = z.strictObject({
  // Stored settings without a master switch retain automatic delivery.
  enabled: z.boolean().optional(),
  speak: timing,
  progress: timing,
  todo: timing,
  delaySeconds: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)]),
  deviceIds: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)).max(mobileReminderDeviceLimit),
});
export type MobileReminderSettings = z.infer<typeof MobileReminderSettingsSchema>;
export type MobileReminderView = { settings: MobileReminderSettings; deliveryEnabled: boolean };
export type MobileNotice =
  | { kind: 'speak'; id: string; conversationId: string }
  | { kind: 'progress' | 'todo'; id: string };
export const PushRegistrationSchema = z.union([
  z.strictObject({ token: z.string().regex(/^(?:[0-9a-f]{2}){1,256}$/) }),
  z.strictObject({
    v: z.literal(2),
    provider: z.literal('apns'),
    kinds: z
      .array(z.enum(mobileNoticeKinds))
      .max(mobileNoticeKinds.length)
      .refine((kinds) => new Set(kinds).size === kinds.length)
      .optional(),
    installationId: z.uuid(),
    appId: z.string().regex(/^[a-zA-Z0-9.-]{1,255}$/),
    token: z.string().regex(/^(?:[0-9a-f]{2}){1,256}$/),
  }),
]);
export type PushRegistration = z.infer<typeof PushRegistrationSchema>;
