import { useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import type { SidechatCommand, SidechatFolder } from '@hi-harness/contracts';
import { makeClientMessageId, useChatCoordinator } from '../../session/chat-coordinator';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBottomSheet, Button, ListRow, TextField } from '../../ui';
import type { Project } from '../chat/sidechats';
import { folderLabel, type FolderPaths } from '../chat/sidechat-folders';

export function FolderSheet({
  folder,
  paths,
  projects,
  selected,
  onSelect,
  onNew,
  onClose,
}: {
  folder: SidechatFolder | null;
  paths: FolderPaths;
  projects: Project[];
  selected: Project | undefined;
  onSelect: (id?: string) => void;
  onNew: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale(),
    { theme } = useTheme();
  const { client, manageSidechats } = useChatCoordinator();
  const [mode, setMode] = useState<'menu' | 'create' | 'rename' | 'move'>('menu');
  const [name, setName] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const createId = useRef<string>(undefined);
  const parent = folder?.id ?? null;
  const folders = projects.filter((p) => !p.virtual);
  const title =
    mode === 'menu'
      ? (folder?.name ?? t('chat.sidechat.project'))
      : mode === 'create'
        ? t(folder ? 'chat.sidechat.folderSub' : 'chat.sidechat.folderNew')
        : t(mode === 'move' ? 'chat.sidechat.folderMove' : 'chat.sidechat.folderRename');
  const show = (next: typeof mode) => {
    setFailed(false);
    setMode(next);
    setName(next === 'rename' ? (folder?.name ?? '') : '');
  };
  async function save(command: SidechatCommand) {
    if (saving.current) return;
    setBusy(true);
    saving.current = true;
    setFailed(false);
    try {
      await manageSidechats(command);
      if (command.action === 'folder-delete' && selected?.id === command.folderId)
        onSelect(folder?.parentId ?? undefined);
      else onClose();
    } catch {
      setFailed(true);
      setBusy(false);
      saving.current = false;
    }
  }
  function submit() {
    if (!name.trim()) return;
    if (mode === 'rename' && folder)
      void save({ action: 'folder-rename', folderId: folder.id, name: name.trim() });
    else
      void save({
        action: 'folder-create',
        folderId: (createId.current ??= makeClientMessageId()),
        parentId: parent,
        name: name.trim(),
      });
  }
  return (
    <AppBottomSheet
      visible
      title={title}
      onClose={onClose}
      onBack={mode !== 'menu' && !busy ? () => show('menu') : undefined}
    >
      {failed && (
        <Text
          accessibilityRole="alert"
          style={[theme.typography.meta, { color: theme.colors.danger }]}
        >
          {t('common.saveFailed')}
        </Text>
      )}
      {mode === 'menu' ? (
        folder ? (
          <View>
            <ListRow
              icon="plus"
              title={t('chat.sidechat.new')}
              onPress={busy ? undefined : () => onNew(folder.id)}
            />
            <ListRow
              icon="folder"
              title={t('chat.sidechat.folderSub')}
              onPress={busy ? undefined : () => show('create')}
            />
            <ListRow
              icon="edit"
              title={t('chat.sidechat.folderRename')}
              onPress={busy ? undefined : () => show('rename')}
            />
            <ListRow
              icon="folder"
              title={t('chat.sidechat.folderMove')}
              onPress={busy ? undefined : () => show('move')}
            />
            <ListRow
              icon="trash"
              destructive
              title={t('chat.sidechat.folderDelete')}
              onPress={
                busy
                  ? undefined
                  : () =>
                      Alert.alert(
                        t('chat.sidechat.folderDelete') + ' · ' + folder.name,
                        t('chat.sidechat.folderConfirm'),
                        [
                          { text: t('common.cancel'), style: 'cancel' },
                          {
                            text: t('common.delete'),
                            style: 'destructive',
                            onPress: () =>
                              void save({ action: 'folder-delete', folderId: folder.id }),
                          },
                        ],
                      )
              }
            />
          </View>
        ) : (
          <>
            <ListRow
              title={t('chat.sidechat.projects')}
              selected={!selected}
              onPress={() => onSelect()}
            />
            {client && (
              <ListRow
                icon="plus"
                title={t('chat.sidechat.folderNew')}
                onPress={() => show('create')}
                showDivider
              />
            )}
            {projects.map((p) => (
              <ListRow
                key={p.id}
                icon={p.virtual ? 'harness' : 'folder'}
                title={folderLabel(paths, p.id) ?? p.name}
                selected={p.id === selected?.id}
                onPress={() => onSelect(p.id)}
              />
            ))}
          </>
        )
      ) : mode === 'move' && folder ? (
        <>
          <ListRow
            title={t('chat.sidechat.folderRoot')}
            selected={!folder.parentId}
            onPress={
              busy
                ? undefined
                : () => void save({ action: 'folder-move', folderId: folder.id, parentId: null })
            }
          />
          {folders
            .filter((f) => !paths.get(f.id)?.some((p) => p.id === folder.id))
            .map((f) => (
              <ListRow
                key={f.id}
                icon="folder"
                title={folderLabel(paths, f.id) ?? f.name}
                selected={folder.parentId === f.id}
                onPress={
                  busy
                    ? undefined
                    : () =>
                        void save({ action: 'folder-move', folderId: folder.id, parentId: f.id })
                }
              />
            ))}
        </>
      ) : (
        <View style={{ gap: 14, padding: 8 }}>
          <TextField
            label={t('chat.sidechat.nameLabel')}
            disabled={busy}
            maxLength={120}
            autoFocus
            value={name}
            onChangeText={(text) => {
              createId.current = undefined;
              setName(text);
            }}
            onSubmitEditing={submit}
          />
          <Button
            label={t('common.save')}
            fullWidth
            disabled={busy || !name.trim()}
            onPress={submit}
          />
        </View>
      )}
    </AppBottomSheet>
  );
}
