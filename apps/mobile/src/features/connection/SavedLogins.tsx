import type { SyncState } from '@hi-harness/client-sdk';
import { useRef, type RefObject } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import Swipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { loginId, type SavedRuntimeProfile } from '../../storage/profiles';
import { useTheme } from '../../theme/theme';
import { RemoteStatusDot, remoteStatusKey } from './RemoteStatusDot';
import { ListRow, SectionHeader } from '../../ui';

export function methodLabel(profile: SavedRuntimeProfile, format: 'full' | 'short' = 'full') {
  if (profile.transportKind === 'hub')
    return format === 'short' ? 'connect.hub' : 'connect.hubE2ee';
  if (profile.transportKind === 'direct-e2ee')
    return format === 'short' ? 'connect.direct' : 'connect.directE2ee';
  return 'connect.directTls';
}

export function SavedLogins({ syncState }: { syncState?: SyncState }) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const openRow = useRef<SwipeableMethods | null>(null);
  const { profiles, session, activeProfile, isOfflineBrowsing, isNetworkOnline } = useConnection();
  const current = session?.profile ?? (isOfflineBrowsing ? activeProfile : null);
  const remoteState = isNetworkOnline && !isOfflineBrowsing ? syncState : 'disconnected';
  if (!profiles.length) return null;
  const accounts = new Map<string, SavedRuntimeProfile[]>();
  for (const profile of profiles) {
    const methods = accounts.get(profile.profileId) ?? [];
    methods.push(profile);
    accounts.set(profile.profileId, methods);
  }
  return (
    <View>
      <SectionHeader label={t('connect.savedRuntimes')} />
      {[...accounts].map(([id, methods]) => {
        const account = methods[0]!;
        const name = account.hostName || account.endpoint;
        const ambiguous = profiles.some(
          (p) =>
            p.profileId !== id && p.hostName === name && p.accountEmail === account.accountEmail,
        );
        const title = [name, account.accountEmail, ambiguous ? account.runtimeId : null]
          .filter(Boolean)
          .join(' · ');
        return (
          <View key={id} style={styles.group}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.inkStrong }]}>
              {title}
            </Text>
            {methods.map((profile) => (
              <SavedMethod
                key={loginId(profile)}
                profile={profile}
                accountTitle={title}
                state={current && loginId(profile) === loginId(current) ? remoteState : undefined}
                selected={!!current && loginId(profile) === loginId(current)}
                openRow={openRow}
              />
            ))}
          </View>
        );
      })}
    </View>
  );
}

function SavedMethod({
  profile,
  accountTitle,
  state,
  selected,
  openRow,
}: {
  profile: SavedRuntimeProfile;
  accountTitle: string;
  state: SyncState | undefined;
  selected: boolean;
  openRow: RefObject<SwipeableMethods | null>;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const { switchProfile, removeProfile } = useConnection();
  const row = useRef<SwipeableMethods>(null);
  const method = t(methodLabel(profile, 'short'));
  const title = selected ? t('connect.currentMethod', { method }) : method;
  const label = [accountTitle, method, profile.endpoint].join('\n');
  const confirm = () => {
    row.current?.close();
    Alert.alert(t('connect.deleteTitle'), label + '\n\n' + t('connect.deleteBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          void removeProfile(loginId(profile)).catch(() => Alert.alert(t('connect.cleanupError')));
        },
      },
    ]);
  };
  const select = () => {
    if (openRow.current) {
      openRow.current.close();
      if (openRow.current === row.current) return;
    }
    if (!selected) void switchProfile(loginId(profile));
  };
  return (
    <Swipeable
      ref={row}
      overshootRight={false}
      overshootLeft={false}
      dragOffsetFromRightEdge={16}
      dragOffsetFromLeftEdge={16}
      rightThreshold={36}
      childrenContainerStyle={{ backgroundColor: theme.colors.canvas }}
      onSwipeableWillOpen={() => {
        if (openRow.current !== row.current) openRow.current?.close();
        openRow.current = row.current;
      }}
      onSwipeableWillClose={() => {
        if (openRow.current === row.current) openRow.current = null;
      }}
      renderRightActions={() => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('connect.deleteLogin', { name: label })}
          style={[styles.remove, { backgroundColor: theme.colors.dangerButton }]}
          onPress={confirm}
        >
          <Text style={[theme.typography.bodyStrong, { color: theme.colors.dangerButtonText }]}>
            {t('common.delete')}
          </Text>
        </Pressable>
      )}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={label + ', ' + t(remoteStatusKey(state))}
        accessibilityState={{ selected }}
        accessibilityActions={[{ name: 'activate' }, { name: 'delete', label: t('common.delete') }]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === 'delete') confirm();
          else if (actionName === 'activate') select();
        }}
      >
        <ListRow
          leading={<RemoteStatusDot state={state} />}
          title={title}
          subtitle={profile.endpoint}
          selected={selected}
          showChevron={!selected}
          onPress={select}
        />
      </View>
    </Swipeable>
  );
}

const styles = StyleSheet.create({
  group: { paddingHorizontal: 4, paddingTop: 10 },
  remove: { minWidth: 84, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center' },
});
