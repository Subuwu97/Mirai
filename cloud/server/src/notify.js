// Minami Cloud's notifications: something was shared with you. Kept by Mirai Account for the bell in every
// app, and pushed to devices with notifications on.
import { config } from './config.js';
import { makeNotifier } from '../../../shared/notify.js';

export const notifier = makeNotifier({ accountsUrl: config.accountsInternalUrl, clientId: config.cloud.clientId, clientSecret: config.cloud.clientSecret });

export function sharedWith(sub, file, byUser, role) {
  notifier.notify(sub, {
    kind: 'file_shared',
    title: `${byUser.name || byUser.username} shared ${(file.is_folder || file.folder) ? 'a folder' : 'a file'} with you`,
    body: `${file.name} · ${role === 'editor' ? 'can edit' : 'can view'}`,
    url: (file.is_folder || file.folder) ? `${config.cloud.publicUrl}/folders/${file.id}` : `${config.cloud.publicUrl}/shared`,
    icon: byUser.picture || undefined,
  });
}
