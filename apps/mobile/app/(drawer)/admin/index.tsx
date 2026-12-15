import { useRouter } from 'expo-router';
import {
  ArrowLeftRight,
  BarChart3,
  Building2,
  ChevronRight,
  FileLock,
  Layers,
  MapPin,
  Network,
  Users,
  Warehouse,
  type LucideIcon,
} from 'lucide-react-native';
import * as React from 'react';
import { Pressable, View } from 'react-native';

import { ItemsLoadingLine } from '@/components/items-loading-line';
import { Card } from '@/components/ui/card';
import { GlassTile } from '@/components/ui/glass/parts';
import { GLASS_BARE_CARD, GlassJoinedRow } from '@/components/ui/glass/screens/admin';
import { useGlass } from '@/components/ui/glass/use-glass';
import { DataListScreen } from '@/components/data-list-screen';
import { Body } from '@/components/ui/text';
import { ADMIN_NOT_AVAILABLE, ADMIN_RESTRICTED_TITLE } from '@/lib/admin-gate-view';
import { useAdminGate, useDrawerEntriesAccess } from '@/lib/use-screen-access';
import { FONT } from '@/lib/theme';
import { useTheme } from '@/lib/use-theme';

interface AdminLink {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

const LINKS: AdminLink[] = [
  { href: '/admin/charters', label: 'Charters', icon: Building2, description: 'Internal cost centers and reporting buckets.' },
  { href: '/admin/warehouses', label: 'Warehouses', icon: Warehouse, description: 'Physical sites with their own inventory.' },
  { href: '/admin/bins', label: 'Bins', icon: MapPin, description: 'Bin codes used for putaway and pick paths.' },
  { href: '/admin/users', label: 'Users', icon: Users, description: 'Every org member with role and last seen.' },
  { href: '/admin/vendor-mappings', label: 'Vendor mappings', icon: Layers, description: 'Map external supplier codes to our suppliers.' },
  { href: '/admin/uom-conversions', label: 'UoM conversions', icon: ArrowLeftRight, description: 'Cases-to-each, dozens-to-each rules.' },
  // Posted counts and their variances live in Cycle counts (filter Completed).
  // The old Reconciliation screen queried a status and a column that do not
  // exist and always showed "No posted counts yet", so it was removed (S5-C).
  { href: '/cycle-counts', label: 'Count history', icon: BarChart3, description: 'Posted cycle counts and their variances: open Cycle counts, filter Completed.' },
  { href: '/admin/audit', label: 'Audit log', icon: FileLock, description: 'Every privileged action with actor and time.' },
];

const LINK_HREFS = LINKS.map((l) => l.href);

/**
 * Admin overview: one card per admin destination, each a named button (the
 * bare Pressable had no role), its description in the muted ink, a sentence
 * in the body face (it was the faint ink, about 3.3:1). Opens for the member
 * the side menu offers it to (organization:update, the permission the web's
 * Admin pages check; "No access." otherwise), and lists only the
 * links the side menu would open for them: Audit log with activity_logs:read,
 * Count history with the cycle counts module and its permission.
 */
export default function AdminOverview() {
  const router = useRouter();
  // Liquid Glass (inferred: the iOS grouped list): the destinations as one
  // grouped surface of iOS rows, each with its icon on the accent tile and a
  // chevron (decoration: the row is still the one button).
  const lg = useGlass();
  const gate = useAdminGate('/admin');
  // A link the side menu would not open for this member (its module off, or
  // its permission not held) would open a screen that turns them away, so it
  // is left out, exactly as the menu leaves it out.
  const linkAccess = useDrawerEntriesAccess(LINK_HREFS);
  const offered = linkAccess.join(',');
  const links = React.useMemo(() => {
    const access = offered.split(',');
    return LINKS.filter((_, i) => access[i] === 'allowed');
  }, [offered]);

  if (gate.view.kind === 'wait') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin' : 'ADMIN'}
        title="Loading"
        emptyTitle="Checking access…"
        emptyBody=""
        data={[]}
        loading
        loadingNote={<ItemsLoadingLine />}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  if (gate.view.kind === 'restricted') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin' : 'ADMIN'}
        title="System"
        italic="settings."
        emptyIcon={Network}
        emptyTitle={ADMIN_RESTRICTED_TITLE}
        emptyBody={ADMIN_NOT_AVAILABLE['/admin']}
        centerStateHeadings
        data={[]}
        loading={false}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  // Not synced yet for this member, or the saved access could not be read:
  // said under the screen's own title; a pull syncs or reads it again.
  if (gate.view.kind === 'message') {
    return (
      <DataListScreen
        eyebrow={lg ? 'Admin' : 'ADMIN'}
        title="System"
        italic="settings."
        emptyIcon={Network}
        emptyTitle=""
        emptyBody=""
        failed={{ title: gate.view.title, body: gate.view.body }}
        centerStateHeadings
        data={[]}
        loading={false}
        refreshing={gate.retrying}
        onRefresh={gate.retry}
        keyExtractor={() => ''}
        renderItem={() => <View />}
      />
    );
  }

  return (
    <DataListScreen
      eyebrow={lg ? 'Admin overview' : 'ADMIN OVERVIEW'}
      title="System"
      italic="settings."
      emptyTitle=""
      emptyBody=""
      data={links}
      loading={false}
      keyExtractor={(l) => l.href}
      renderItem={
        lg
          ? (l, i) => (
              <GlassJoinedRow lg={lg} index={i} count={links.length} inset={58}>
                <Pressable
                  onPress={() => router.push(l.href as never)}
                  accessibilityRole="button"
                  style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
                >
                  <Card padding={14} style={GLASS_BARE_CARD}>
                    <AdminRow link={l} />
                  </Card>
                </Pressable>
              </GlassJoinedRow>
            )
          : (l) => (
              <Pressable
                onPress={() => router.push(l.href as never)}
                accessibilityRole="button"
                style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
              >
                <Card padding={14}>
                  <AdminRow link={l} />
                </Card>
              </Pressable>
            )
      }
    />
  );
}

function AdminRow({ link }: { link: AdminLink }) {
  const { c } = useTheme();
  const lg = useGlass();
  const Icon = link.icon;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: lg ? 12 : 14 }}>
      {lg ? <GlassTile icon={Icon} fill={lg.g.accent} /> : null}
      {lg ? null : (
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.hair,
            backgroundColor: c.card,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon size={18} color={c.ink} strokeWidth={1.5} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body size={15} color={c.ink} style={{ fontFamily: FONT.display }}>
          {link.label}
        </Body>
        <Body size={13} muted style={{ marginTop: 2 }}>
          {link.description}
        </Body>
      </View>
      {lg ? <ChevronRight size={14} color={lg.ios.l2} strokeWidth={1.8} /> : null}
    </View>
  );
}
