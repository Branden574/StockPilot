import { resolveOrgTimezone } from '@stockpilot/core';
import { useRouter } from 'expo-router';
import {
  Calendar,
  ChevronLeft,
  Clock,
  MapPin,
  User,
  Warehouse,
} from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip } from '@/components/ui/chip';
import { Field } from '@/components/ui/field';
import { Pill } from '@/components/ui/pill';
import { IconChip } from '@/components/ui/row';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { SceneBackground } from '@/components/ui/glass/scene-background';
import { GlassSubline } from '@/components/ui/glass/parts';
import { GLASS_ITEM } from '@/components/ui/glass/screens/item';
import { GLASS_LIST, glassListTitle } from '@/components/ui/glass/screens/list';
import { GLASS_OPS } from '@/components/ui/glass/screens/ops';
import { useGlass } from '@/components/ui/glass/use-glass';
import { useAuth } from '@/lib/auth-context';
import { shouldStackRow } from '@/lib/dynamic-type-layout';
import { readOrgTimeZone } from '@/lib/order-readiness';
import {
  eventEndAt,
  eventStartAt,
  formatEventEnd,
  formatEventStart,
} from '@/lib/org-zone-times';
import { nextKnownOrgZone, type KnownOrgZone } from '@/lib/receive-overdue';
import {
  createScheduleEvent,
  scheduleCreateAlert,
  type ScheduleCreateOutcome,
} from '@/lib/schedule-create';
import { isOnline } from '@/lib/sync';
import { useOrg } from '@/lib/use-org';
import { supabase } from '@/lib/supabase';
import { useTheme } from '@/lib/use-theme';

interface WarehouseRow {
  id: string;
  name: string;
}

/**
 * Mobile MVP for scheduling an event. The event is saved by the server
 * (schedule-create.ts), through the route the web's calendar shares, which
 * checks who may add it and records it. Date picking is
 * intentionally simple (days from now + time-of-day picker) — a real
 * native calendar UX is its own follow-up; this still gets you on the
 * shared org calendar.
 *
 * The look (redesign P5.10): the shared text boxes, warehouse chips and
 * checkbox on the per-mode palette. What is typed is content, so it grows
 * with the text size as these boxes always did (0 lifts the shared box's
 * input ceiling). The warehouse read says when it failed, and an
 * organization with none shows None alone, where both used to spin forever.
 */
export default function NewScheduleEvent() {
  const router = useRouter();
  const { orgId } = useOrg();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { c } = useTheme();
  // Liquid Glass (an inferred extension of the iOS boards' grouped forms):
  // the scene, Back in the glass nav, the title block and the form 16 from
  // the sides; the shared boxes, chips, checkbox and cards draw their own
  // glass. Every field and word stays.
  const lg = useGlass();
  const { fontScale } = useWindowDimensions();
  // Days and time sit side by side, one over the other past the stacking scale.
  const stacked = shouldStackRow(fontScale);
  const [warehouses, setWarehouses] = React.useState<WarehouseRow[]>([]);
  // The warehouse read: loading, answered, or failed (the field is optional,
  // so None stays offered after a failure).
  const [warehousesRead, setWarehousesRead] = React.useState<'loading' | 'ready' | 'failed'>(
    'loading',
  );
  const [warehouseId, setWarehouseId] = React.useState<string | null>(null);
  const [title, setTitle] = React.useState('');
  const [daysFromNow, setDaysFromNow] = React.useState('0');
  const [timeOfDay, setTimeOfDay] = React.useState('09:00');
  const [durationHours, setDurationHours] = React.useState('1');
  const [allDay, setAllDay] = React.useState(false);
  const [location, setLocation] = React.useState('');
  const [requesterName, setRequesterName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // The account and organization on screen. An event is sent under them, and
  // an answer that arrives after either changed says nothing.
  const shownFor = `${userId ?? ''}:${orgId ?? ''}`;
  const shownForRef = React.useRef(shownFor);
  React.useLayoutEffect(() => {
    shownForRef.current = shownFor;
  });
  // Held in a ref too, so two taps in one frame send one event.
  const submitting = React.useRef(false);
  // The account and organization a try was sent under that got no clear
  // answer: the event may be on the Schedule. Kept until a try under them is
  // answered as saved, or the screen is left.
  const unknownFor = React.useRef<string | null>(null);
  // The organization's time zone, read the way the Receive screen reads it.
  // Until it is read the times use the phone's own clock, as they did.
  const [knownZone, setKnownZone] = React.useState<KnownOrgZone | null>(null);

  React.useEffect(() => {
    if (!orgId) return;
    void (async () => {
      const { data, error } = await supabase
        .from('warehouses')
        .select('id, name')
        .eq('organization_id', orgId)
        .neq('status', 'archived')
        .order('name', { ascending: true });
      if (error) {
        setWarehousesRead('failed');
        return;
      }
      const list = (data ?? []) as WarehouseRow[];
      setWarehouses(list);
      setWarehousesRead('ready');
    })();
  }, [orgId]);

  React.useEffect(() => {
    if (!orgId) return;
    void (async () => {
      const zone = await readOrgTimeZone(supabase, orgId);
      setKnownZone((prev) => nextKnownOrgZone(prev, orgId, zone));
    })();
  }, [orgId]);

  // An organization with no zone set reads as core's default zone, as on the
  // web and on Receive; not read yet is null (the phone's clock).
  const zone =
    knownZone !== null && knownZone.orgId === orgId ? resolveOrgTimezone(knownZone.zone) : null;

  const startsAt = React.useMemo(
    () => eventStartAt(new Date(), daysFromNow, timeOfDay, allDay, zone),
    [daysFromNow, timeOfDay, allDay, zone],
  );

  const endsAt = React.useMemo(
    () => eventEndAt(startsAt, durationHours, allDay, zone),
    [startsAt, durationHours, allDay, zone],
  );

  const canSubmit =
    Boolean(orgId) &&
    Boolean(userId) &&
    title.trim().length > 0 &&
    Boolean(startsAt) &&
    !busy;

  // The server saves the event. The screen goes back only once the server
  // has answered that it is on the Schedule.
  async function submit() {
    if (!orgId || !userId || !startsAt) return;
    if (submitting.current) return;
    submitting.current = true;
    const startedFor = shownForRef.current;
    setBusy(true);
    let outcome: ScheduleCreateOutcome;
    try {
      outcome = await createScheduleEvent(
        { title, startsAt, endsAt, allDay, location, warehouseId, requesterName },
        orgId,
        userId,
        isOnline,
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
    if (outcome.kind === 'unconfirmed') unknownFor.current = startedFor;
    if (outcome.kind === 'saved' && unknownFor.current === startedFor) unknownFor.current = null;
    if (shownForRef.current !== startedFor) return;
    if (outcome.kind !== 'saved') {
      // A refusal, or no clear answer: the form stays as it is.
      const said = scheduleCreateAlert(outcome, unknownFor.current === startedFor);
      Alert.alert(said.title, said.message);
      return;
    }
    router.back();
  }

  return (
    <View style={[styles.root, { backgroundColor: lg ? 'transparent' : c.paper }]}>
      {lg ? <SceneBackground /> : null}
      <SafeAreaView edges={['top']} style={{ backgroundColor: lg ? 'transparent' : c.paper }}>
        <View style={lg ? GLASS_LIST.nav : styles.topbar}>
          <IconChip icon={ChevronLeft} onPress={() => router.back()} accessibilityLabel="Back" minTap />
        </View>
        <View style={lg ? [styles.head, GLASS_OPS.recordHead] : styles.head}>
          {/* Liquid Glass: the record head (iOS-Item): the title at 26/31 with
              no emphasis and no full stop, the eyebrow's words under it. */}
          {lg ? null : <Eyebrow>SCHEDULE · NEW EVENT</Eyebrow>}
          <Display
            size={lg ? 26 : 32}
            style={lg ? GLASS_ITEM.name : { marginTop: 12 }}
            accessibilityRole={lg ? 'header' : undefined}
          >
            {lg ? glassListTitle('Add to', 'calendar.') : 'Add to '}
            {lg ? null : <Em>calendar.</Em>}
          </Display>
          {lg ? <GlassSubline style={GLASS_LIST.sub}>Schedule · New event</GlassSubline> : null}
        </View>
      </SafeAreaView>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: lg ? 16 : 20, paddingBottom: 40, gap: 14 }}
          keyboardShouldPersistTaps="handled"
        >
          <FormSection icon={Calendar} label="EVENT">
            <Field
              label="TITLE"
              accessibilityLabel="Title"
              value={title}
              onChangeText={setTitle}
              placeholder="Delivery to the main office"
              autoCapitalize="sentences"
              maxFontSizeMultiplier={0}
            />
          </FormSection>

          <FormSection icon={Clock} label="WHEN">
            <View style={{ flexDirection: stacked ? 'column' : 'row', gap: 12 }}>
              <View style={stacked ? undefined : { flex: 1 }}>
                <Field
                  label="DAYS FROM TODAY"
                  accessibilityLabel="Days from today"
                  value={daysFromNow}
                  onChangeText={setDaysFromNow}
                  placeholder="0"
                  keyboardType="number-pad"
                  maxFontSizeMultiplier={0}
                />
              </View>
              {!allDay ? (
                <View style={stacked ? undefined : { flex: 1 }}>
                  <Field
                    label="TIME (HH:MM)"
                    accessibilityLabel="Time"
                    value={timeOfDay}
                    onChangeText={setTimeOfDay}
                    placeholder="09:00"
                    maxFontSizeMultiplier={0}
                  />
                </View>
              ) : null}
            </View>
            {!allDay ? (
              <Field
                label="DURATION (HOURS)"
                accessibilityLabel="Duration in hours"
                value={durationHours}
                onChangeText={setDurationHours}
                placeholder="1"
                keyboardType="decimal-pad"
                maxFontSizeMultiplier={0}
              />
            ) : null}
            {/* The shared checkbox: announced as a checkbox with its state,
                in a 44pt frame (the hand-drawn box had neither). */}
            <Checkbox
              checked={allDay}
              onChange={() => setAllDay((v) => !v)}
              label="All-day event"
            />
            {startsAt ? (
              <Mono size={11} tracking={0.04} color={c.ink3}>
                Starts {formatEventStart(startsAt, allDay, zone)}
                {endsAt && !allDay ? ` · ends ${formatEventEnd(endsAt, zone)}` : ''}
              </Mono>
            ) : null}
          </FormSection>

          <FormSection icon={MapPin} label="WHERE">
            <Field
              label="LOCATION TEXT"
              accessibilityLabel="Location text"
              value={location}
              onChangeText={setLocation}
              placeholder="Dock 2, customer HQ, etc."
              maxFontSizeMultiplier={0}
            />
          </FormSection>

          <FormSection icon={Warehouse} label="WAREHOUSE (OPTIONAL)">
            {warehousesRead === 'loading' ? (
              <ActivityIndicator color={c.ink} style={{ paddingVertical: 8 }} />
            ) : (
              <View style={{ gap: 10 }}>
                {warehousesRead === 'failed' ? (
                  <Body size={13} color={c.critText} accessibilityRole="alert">
                    Could not load warehouses.
                  </Body>
                ) : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Chip
                    label="None"
                    active={warehouseId === null}
                    onPress={() => setWarehouseId(null)}
                  />
                  {warehouses.map((w) => (
                    <Chip
                      key={w.id}
                      label={w.name}
                      active={w.id === warehouseId}
                      onPress={() => setWarehouseId(w.id)}
                    />
                  ))}
                </View>
              </View>
            )}
          </FormSection>

          <FormSection icon={User} label="REQUESTER (OPTIONAL)">
            <Field
              label="NAME"
              accessibilityLabel="Requester name"
              value={requesterName}
              onChangeText={setRequesterName}
              placeholder="Who asked for this?"
              autoCapitalize="words"
              maxFontSizeMultiplier={0}
            />
          </FormSection>

          <Pill status="warn" style={{ alignSelf: 'flex-start', marginTop: 4 }}>
            MVP · simple form
          </Pill>
          <Body size={12.5} muted style={{ marginTop: 4 }}>
            This adds an event to the team calendar. Recurring events, drag-and-drop reschedule, and attendees stay on web for now.
          </Body>

          <Button block onPress={submit} disabled={!canSubmit} style={{ marginTop: 12 }}>
            {busy ? 'Saving…' : 'Add to calendar'}
          </Button>
          <Button block variant="ghost" onPress={() => router.back()}>
            Cancel
          </Button>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function FormSection({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Calendar;
  label: string;
  children: React.ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Card padding={14}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }}>
        <Icon size={14} color={c.ink} strokeWidth={1.5} />
        <Mono size={10.5} tracking={0.12} upper color={c.ink3}>
          {label}
        </Mono>
      </View>
      <View style={{ gap: 12 }}>{children}</View>
    </Card>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  // The back chip's 44pt frame (IconChip minTap) is 3pt wider than the 38pt
  // chip on every side, so the bar takes 3pt off its padding (12, 8) and what
  // sits under it 3pt off its top: the chip and the title sit where they did.
  topbar: {
    paddingHorizontal: 9,
    paddingTop: 5,
    flexDirection: 'row',
  },
  head: { paddingHorizontal: 20, paddingTop: 9, paddingBottom: 12 },
});
