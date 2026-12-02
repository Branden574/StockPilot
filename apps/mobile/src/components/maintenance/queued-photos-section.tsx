import { Camera, ImageIcon, X } from 'lucide-react-native';
import * as React from 'react';
import { Image, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';

import { Card } from '@/components/ui/card';
import { Body, Mono } from '@/components/ui/text';
import { PHOTO_BACKGROUND } from '@/components/ui/tones';
import type { QueuedPhoto } from '@/lib/maintenance-new-form';
import { useTheme } from '@/lib/use-theme';

/**
 * Photos chosen on the New maintenance request form, before the request is
 * saved. They upload once it is saved (the screen's second step shows each
 * one's progress). Everything wraps and grows with the text size: the two
 * source buttons wrap onto a second line, rows have no fixed height.
 */
export function QueuedPhotosSection({
  photos,
  max,
  onCamera,
  onLibrary,
  onRemove,
  capsuleStyle,
}: {
  photos: QueuedPhoto[];
  max: number;
  onCamera: () => void;
  onLibrary: () => void;
  onRemove: (key: string) => void;
  /** The newer look's capsule recipe for the two source buttons (the screen
   *  passes it, so this file draws no look of its own); false in Classic. */
  capsuleStyle?: ViewStyle | false | null;
}) {
  const { c } = useTheme();
  return (
    <View style={{ marginTop: 14 }}>
      <Body size={13} muted>
        Photos are optional. They are added after the request is saved ({photos.length} of {max}).
      </Body>
      <View style={styles.buttons}>
        <Pressable
          onPress={onCamera}
          accessibilityRole="button"
          accessibilityLabel="Camera, take a photo for this request"
          style={({ pressed }) => [
            styles.addBtn,
            { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
            capsuleStyle || undefined,
          ]}
        >
          <Camera size={18} color={c.ink} strokeWidth={1.5} />
          <Mono size={10} tracking={0.06} color={c.ink} style={{ marginLeft: 6 }}>
            CAMERA
          </Mono>
        </Pressable>
        <Pressable
          onPress={onLibrary}
          accessibilityRole="button"
          accessibilityLabel="Library, choose a photo from your library for this request"
          style={({ pressed }) => [
            styles.addBtn,
            { borderColor: c.hair2, backgroundColor: c.card, opacity: pressed ? 0.7 : 1 },
            capsuleStyle || undefined,
          ]}
        >
          <ImageIcon size={18} color={c.ink} strokeWidth={1.5} />
          <Mono size={10} tracking={0.06} color={c.ink} style={{ marginLeft: 6 }}>
            LIBRARY
          </Mono>
        </Pressable>
      </View>
      {photos.map((p) => (
        <Card key={p.key} padding={10} style={{ marginBottom: 10 }}>
          <View style={styles.row}>
            <View style={[styles.thumb, { borderColor: c.hair }]}>
              <Image source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Body size={13} color={c.ink}>
                {p.fileName ?? 'Photo'}
              </Body>
            </View>
            <Pressable
              onPress={() => onRemove(p.key)}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${p.fileName ?? 'photo'}`}
              style={styles.removeFrame}
            >
              <X size={18} color={c.ink} strokeWidth={1.8} />
            </Pressable>
          </View>
        </Card>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10, marginBottom: 14 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1,
    borderRadius: 999,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
    backgroundColor: PHOTO_BACKGROUND,
  },
  removeFrame: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
});
