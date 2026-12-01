import { Image } from 'expo-image';
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native';
import * as React from 'react';
import {
  Pressable,
  ScrollView,
  type ImageStyle,
  type StyleProp,
  StyleSheet,
  type ViewStyle, useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Modal } from '@/components/ui/modal';
import { IconChip } from '@/components/ui/row';
import { Body, Mono } from '@/components/ui/text';
import {
  clampPhotoIndex,
  openPhotoLabel,
  stepPhotoIndex,
  viewerCaption,
} from '@/lib/photo-set-viewer';
import { useTheme } from '@/lib/use-theme';

export type MaintenancePhoto = { id: string; url: string; thumbUrl?: string | null };

/**
 * Thumbnails for one set of maintenance photos (requester photos, or resolution
 * proof); a tap opens that photo large in a full-screen viewer with previous and
 * next inside the same set. The large image is the photo's full signed link
 * (`url`), the thumbnail its `thumbUrl`. Both arrive already signed, so plain
 * expo-image is used with no cacheKey, as the screen did before: the item-images
 * cache helpers are tied to another bucket. Pinch zoom is the iOS ScrollView zoom
 * the shared PhotoViewer uses (that viewer shows one photo, so it is not used here).
 */
export function MaintenancePhotoGrid({
  photos,
  kind,
  style,
  thumbStyle,
}: {
  photos: MaintenancePhoto[];
  kind: 'request' | 'resolution';
  /** The grid's own layout style (the screen's photoGrid). */
  style: StyleProp<ViewStyle>;
  /** The thumbnail's look (the screen's photoThumb and hairline). */
  thumbStyle: StyleProp<ImageStyle>;
}) {
  const [open, setOpen] = React.useState<number | null>(null);
  const count = photos.length;
  return (
    <>
      <View style={style}>
        {photos.map((p, i) => (
          <Pressable
            key={p.id}
            onPress={() => setOpen(i)}
            accessibilityRole="button"
            accessibilityLabel={openPhotoLabel(i + 1, count, kind)}
            style={styles.thumbFrame}
          >
            <Image
              source={{ uri: p.thumbUrl ?? p.url }}
              style={thumbStyle}
              contentFit="cover"
            />
          </Pressable>
        ))}
      </View>
      {open !== null && count > 0 ? (
        <PhotoSetViewer
          photos={photos}
          kind={kind}
          index={clampPhotoIndex(open, count)}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function PhotoSetViewer({
  photos,
  kind,
  index,
  onIndex,
  onClose,
}: {
  photos: MaintenancePhoto[];
  kind: 'request' | 'resolution';
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { c } = useTheme();
  const [failed, setFailed] = React.useState<string | null>(null);
  const photo = photos[index];
  const prev = stepPhotoIndex(index, photos.length, -1);
  const next = stepPhotoIndex(index, photos.length, 1);
  if (!photo) return null;
  const broken = failed === photo.id;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: c.paper }}>
        {/* key: a new photo remounts the zoom ScrollView at zoom 1. */}
        <ScrollView
          key={photo.id}
          style={{ flex: 1 }}
          contentContainerStyle={{ width, height }}
          maximumZoomScale={4}
          minimumZoomScale={1}
          bouncesZoom
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        >
          <Image
            source={{ uri: photo.url }}
            style={{ width, height }}
            contentFit="contain"
            onError={() => setFailed(photo.id)}
            accessibilityLabel={viewerCaption(index + 1, photos.length, kind)}
          />
        </ScrollView>

        {broken ? (
          <View pointerEvents="none" style={[styles.center, { paddingHorizontal: 32 }]}>
            <Body size={14} style={{ textAlign: 'center' }}>
              This photo could not be loaded. Close it and reopen the request to refresh the link.
            </Body>
          </View>
        ) : null}

        <View style={{ position: 'absolute', top: insets.top + 6, right: 12 }}>
          <IconChip
            icon={X}
            shape="circle"
            onPress={onClose}
            accessibilityLabel="Close photo viewer"
            minTap
          />
        </View>

        <View
          style={[styles.bar, { bottom: insets.bottom + 16 }]}
        >
          <View style={styles.side}>
            {prev !== null ? (
              <Pressable
                onPress={() => onIndex(prev)}
                accessibilityRole="button"
                accessibilityLabel="Previous photo"
                style={[styles.navButton, { borderColor: c.hair, backgroundColor: c.card }]}
              >
                <ChevronLeft size={22} color={c.ink} strokeWidth={1.75} />
              </Pressable>
            ) : null}
          </View>
          <View
            pointerEvents="none"
            style={[styles.caption, { borderColor: c.hair, backgroundColor: c.card }]}
          >
            <Mono size={11} tracking={0.08} upper color={c.ink2} numberOfLines={2}>
              {viewerCaption(index + 1, photos.length, kind)}
            </Mono>
          </View>
          <View style={styles.side}>
            {next !== null ? (
              <Pressable
                onPress={() => onIndex(next)}
                accessibilityRole="button"
                accessibilityLabel="Next photo"
                style={[styles.navButton, { borderColor: c.hair, backgroundColor: c.card }]}
              >
                <ChevronRight size={22} color={c.ink} strokeWidth={1.75} />
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // 72pt thumb inside a Pressable frame; minimum 44 in both directions.
  thumbFrame: { minWidth: 44, minHeight: 44 },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  bar: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  side: { width: 44, height: 44 },
  navButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  caption: {
    flexShrink: 1,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
});
