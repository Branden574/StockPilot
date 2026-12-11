import { useFocusEffect } from 'expo-router';
import { ArrowRight, Eye, EyeOff, Fingerprint, Mail, ScanFace } from 'lucide-react-native';
import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import { AuthShell } from '@/components/auth/auth-shell';
import { BiometricOptInSheet } from '@/components/biometric-optin-sheet';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { GLASS_AUTH, GlassAuthPanelBackdrop } from '@/components/ui/glass/screens/auth';
import { useGlass } from '@/components/ui/glass/use-glass';
import { Body, Display, Em, Eyebrow, Mono } from '@/components/ui/text';
import { useAuth } from '@/lib/auth-context';
import {
  getBiometricCapability,
  isBiometricEnabledForUser,
  promptBiometric,
} from '@/lib/biometric';
import { enableFirstMessage, signInFirstMessage } from '@/lib/biometric-wording';
import { API_BASE } from '@/lib/api';
import {
  beginSignInVisit,
  clearSignInNotice,
  signInNotice,
  subscribeSignInNotice,
} from '@/lib/sign-in-notice';
import { supabase } from '@/lib/supabase';
import { signInIntro } from '@/lib/sign-in-intro';
import { useTheme } from '@/lib/use-theme';

export default function SignIn() {
  // Liquid Glass: the Auth-SignIn-Mobile card in its glass ring over the
  // scene (the heading over its line, the fields and Sign in in the card, the
  // rule, Face ID and the invitation note under it); every field, link,
  // toggle, message and the Face ID path stay.
  const lg = useGlass();
  // The intro line is one short sentence at the accessibility text sizes (N119).
  const { fontScale } = useWindowDimensions();
  const { signIn } = useAuth();
  const { c } = useTheme();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPw, setShowPw] = React.useState(false);
  const [keepIn, setKeepIn] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [showOptIn, setShowOptIn] = React.useState(false);
  const [bioCapable, setBioCapable] = React.useState(false);
  const [bioLabel, setBioLabel] = React.useState<'Face ID' | 'Touch ID' | 'Fingerprint' | 'Biometric'>('Face ID');
  // The glyph follows the device type, as on the lock screen (review of #1027).
  const BioIcon = bioLabel === 'Fingerprint' || bioLabel === 'Touch ID' ? Fingerprint : ScanFace;

  // Why the phone was signed out, when the server said this account is
  // disabled (sign-in-notice.ts): said here until the person tries to sign
  // in again (Sign in, Face ID), a session starts, they tap Forgot password,
  // or they leave this screen. An error of this screen's own comes first.
  const notice = React.useSyncExternalStore(subscribeSignInNotice, signInNotice);
  const shownError = error ?? notice;
  // Leaving the screen (it loses focus or unmounts) ends the notice, once it
  // was here long enough to be read: the sign-out's own way here can mount
  // this screen and replace it at once, and the one that stays still says it.
  useFocusEffect(React.useCallback(() => beginSignInVisit(), []));

  // iOS ignores accessibilityLiveRegion, so a new error is said aloud: before,
  // VoiceOver stayed silent when a sign-in or a reset request failed.
  React.useEffect(() => {
    if (shownError) AccessibilityInfo.announceForAccessibility(shownError);
  }, [shownError]);

  // Probe biometric capability once on mount so we know whether to
  // show the Face ID / Fingerprint quick-sign-in card. If the device
  // has no biometric hardware or the user has none enrolled, hide it.
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cap = await getBiometricCapability();
      if (cancelled) return;
      if (cap.hasHardware && cap.isEnrolled) {
        setBioCapable(true);
        setBioLabel(cap.label === 'Iris' ? 'Biometric' : cap.label);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // "Sign in with Face ID" path — checks for a stored Supabase session
  // (from a prior successful email/password sign-in on this device),
  // prompts biometric, and resumes the session on success. If there is
  // no stored session yet, point the user at email/password — we never
  // store passwords on-device, only the encrypted Supabase refresh
  // token which Supabase itself manages via SecureStore.
  async function signInWithBiometric() {
    setError(null);
    clearSignInNotice();
    const { data } = await supabase.auth.getSession();
    if (!data.session?.user) {
      setError(signInFirstMessage(bioLabel));
      return;
    }
    const enabled = await isBiometricEnabledForUser(data.session.user.id);
    if (!enabled) {
      setError(enableFirstMessage(bioLabel));
      return;
    }
    const ok = await promptBiometric(`Sign in to StockPilot with ${bioLabel}`);
    if (!ok) {
      setError(`${bioLabel} couldn’t verify. Try again or use your password.`);
      return;
    }
    // Session is already valid — Supabase restored it; setting it on
    // the auth context happens automatically via onAuthStateChange.
    // We just need to nudge the router away from the auth group.
    await supabase.auth.refreshSession();
  }

  async function submit() {
    setError(null);
    clearSignInNotice();
    setBusy(true);
    const res = await signIn(email.trim(), password);
    if (res.error) {
      setBusy(false);
      setError(res.error);
      return;
    }
    try {
      const cap = await getBiometricCapability();
      if (cap.hasHardware && cap.isEnrolled) {
        const { data } = await supabase.auth.getUser();
        const uid = data.user?.id;
        if (uid && !(await isBiometricEnabledForUser(uid))) {
          setShowOptIn(true);
        }
      }
    } catch {
      // capability probe failure is non-fatal — proceed without prompt
    }
    setBusy(false);
  }

  // Password reset: the WEB backend mints the link and emails it via
  // Resend (POST /api/v1/auth/password-reset, anti-enumeration: always
  // ok). Never call supabase.auth.resetPasswordForEmail from the device —
  // it routes through Supabase's built-in mailer (capped ~2 emails/hour,
  // silently) and emails a link whose session comes back in a URL
  // fragment no server can read, stranding the user on /signin. The
  // emailed link completes in the phone's browser.
  async function forgotPassword() {
    // Asked for something else: the notice ends here, so clearing this
    // screen's own error below never brings it back.
    clearSignInNotice();
    const target = email.trim();
    if (!target) {
      setError('Enter your email above first, then tap “Forgot?”.');
      return;
    }
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/password-reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: target }),
      });
      if (!res.ok) {
        setError('Could not request a reset right now. Try again shortly.');
        return;
      }
    } catch {
      setError('Could not request a reset right now. Check your connection.');
      return;
    }
    Alert.alert(
      'Check your email',
      `If an account exists for ${target}, we’ve sent a link to reset your password.`,
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Its own ScrollView and keyboard-avoiding view: the shell's stay off. */}
      <AuthShell scroll={false}>
        <BiometricOptInSheet
          visible={showOptIn}
          onDismiss={() => setShowOptIn(false)}
        />
        <ScrollView
          contentContainerStyle={lg ? GLASS_AUTH.panel : { paddingBottom: 30 }}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {lg ? <GlassAuthPanelBackdrop /> : null}
          <View style={lg ? GLASS_AUTH.signHead : { marginTop: 28 }}>
            {lg ? null : <Eyebrow>WELCOME BACK</Eyebrow>}
            <Display
              size={lg ? 26 : 36}
              style={lg ? GLASS_AUTH.h1 : { marginTop: 16 }}
              accessibilityRole={lg ? 'header' : undefined}
            >
              Sign in to {lg ? 'StockPilot' : <Em>StockPilot</Em>}
            </Display>
            <Body
              muted
              color={lg ? lg.c.ink2 : undefined}
              style={lg ? GLASS_AUTH.h1Line : { marginTop: 12, maxWidth: 320 }}
            >
              {signInIntro(fontScale)}
            </Body>
          </View>

          <Card hero style={lg ? GLASS_AUTH.form : { padding: 22, marginTop: 26, gap: 18 }}>
            <Field
              label="EMAIL"
              placeholder="ops@stockpilot.app"
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="username"
              value={email}
              onChangeText={setEmail}
              trailing={<Mail size={18} color={c.ink4} strokeWidth={1.4} />}
            />
            <Field
              label="PASSWORD"
              placeholder="••••••••••••"
              secureTextEntry={!showPw}
              autoComplete="current-password"
              textContentType="password"
              value={password}
              onChangeText={setPassword}
              trailing={
                // A named button in a real 44pt frame (the field's slot holds
                // only the 18pt icon, and hitSlop never reached past it). The
                // frame covers the 44pt the field keeps free past the typed
                // text and the icon keeps its place (styles.eyeFrame); the
                // names are the web password field's.
                <Pressable
                  onPress={() => setShowPw((p) => !p)}
                  accessibilityRole="button"
                  accessibilityLabel={showPw ? 'Hide password' : 'Show password'}
                  style={styles.eyeFrame}
                >
                  {showPw ? (
                    <EyeOff size={18} color={c.ink4} strokeWidth={1.4} />
                  ) : (
                    <Eye size={18} color={c.ink4} strokeWidth={1.4} />
                  )}
                </Pressable>
              }
            />

            <View style={styles.metaRow}>
              {/* The shared checkbox: VoiceOver hears a checkbox and whether it
                  is ticked. Same words, same toggle, same state as before (it
                  is still never passed to signIn: an owner decision, CONFLICTS
                  section B). */}
              <Checkbox
                checked={keepIn}
                onChange={() => setKeepIn((v) => !v)}
                label="Keep me signed in"
                style={styles.keepIn}
              />
              <Pressable
                onPress={forgotPassword}
                accessibilityRole="button"
                style={styles.forgotFrame}
              >
                <Body
                  size={13}
                  color={c.ink2}
                  style={{ borderBottomWidth: 1, borderBottomColor: c.hair2 }}
                >
                  Forgot?
                </Body>
              </Pressable>
            </View>

            {shownError ? (
              <Body size={13} color={c.critText}>
                {shownError}
              </Body>
            ) : null}

            <Button
              block
              onPress={submit}
              disabled={busy}
              trailing={
                busy ? (
                  <ActivityIndicator size="small" color={c.paper} />
                ) : (
                  <ArrowRight size={16} color={c.paper} strokeWidth={1.6} />
                )
              }
            >
              Sign in
            </Button>
          </Card>

          <View style={[styles.divider, lg && GLASS_AUTH.divider]}>
            <View style={[styles.line, { backgroundColor: c.hair }]} />
            <Mono size={10.5} tracking={0.18} upper color={c.ink3}>
              or
            </Mono>
            <View style={[styles.line, { backgroundColor: c.hair }]} />
          </View>

          {bioCapable ? (
            <View style={{ marginTop: 18 }}>
              <Button
                block
                variant="outline"
                onPress={signInWithBiometric}
                leading={<BioIcon size={20} color={c.ink} strokeWidth={1.4} />}
              >
                {`Sign in with ${bioLabel}`}
              </Button>
            </View>
          ) : null}

          <View style={[styles.footer, lg && GLASS_AUTH.footer]}>
            <Body
              size={13}
              color={lg ? lg.c.ink2 : c.ink3}
              style={lg ? GLASS_AUTH.footerText : { textAlign: 'center' }}
            >
              New to StockPilot? Your organization admin can invite you.
            </Body>
          </View>
        </ScrollView>
      </AuthShell>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    // "Keep me signed in" and "Forgot?" cannot share a line once the label
    // grows, and unwrapped it is Forgot? — the only password-reset entry
    // point in the app — that gets pushed off the right edge.
    flexWrap: 'wrap',
    gap: 10,
  },
  // The checkbox's label may wrap, so it yields width to Forgot?.
  keepIn: {
    flexShrink: 1,
  },
  // 44pt targets, as real frames (never hitSlop): see the trailing note.
  // The field holds its trailing slot 12pt in from the box's right edge and
  // ends the typed text 44pt in, so the frame reaches 12pt past the slot
  // (marginRight -12) to cover exactly those 44pt: a tap on the password's
  // last letters still puts the caret there instead of showing it. The
  // paddingRight hands the 12pt back, so the icon stays where it was.
  eyeFrame: {
    width: 44,
    height: 44,
    marginRight: -12,
    paddingRight: 12,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  // At least 44pt each way (the word alone is about 42pt wide, 34pt at the
  // smallest text size), the word at the frame's right edge, so it stays at
  // the row's end and its underline stays under the word.
  forgotFrame: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  divider: {
    marginTop: 26,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  line: {
    flex: 1,
    height: 1,
  },
  footer: {
    marginTop: 28,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'baseline',
  },
});
