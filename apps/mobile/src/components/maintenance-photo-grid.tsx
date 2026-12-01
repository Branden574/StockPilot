import { Image } from 'expo-image';
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native';
import * as React from 'react';
import {
  ActivityIndicator,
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
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/row';
import { Body, Mono } from '@/components/ui/text';
import {
  clampPhotoIndex,
  initialPhotoLoad,
  openPhotoLabel,
  PHOTO_FAILED_MESSAGE,
  PHOTO_LOAD_TIMEOUT_MS,
  photoErrored,
  photoLoaded,
  photoRetried,
  photoStepped,
  photoTimedOut,
  type PhotoLoadState,
  stepPhotoIndex,
  viewerCaption,
  viewerNoun,
  viewerPosition,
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
  const win = useWindowDimensions();
  const { c } = useTheme();
  const [area, setArea] = React.useState<{ width: number; height: number } | null>(null);
  const photo = photos[index];
  const photoId = photo?.id;
  // The load state belongs to one photo: reading it for another photo gives the
  // fresh state, so stepping resets it with no effect.
  const [loadFor, setLoadFor] = React.useState<{ id: string | undefined; state: PhotoLoadState }>({
    id: photoId,
    state: initialPhotoLoad,
  });
  const load = loadFor.id === photoId ? loadFor.state : photoStepped();
  const setLoad = (fn: (s: PhotoLoadState) => PhotoLoadState) =>
    setLoadFor((prev) => ({
      id: photoId,
      state: fn(prev.id === photoId ? prev.state : photoStepped()),
    }));
  const prev = stepPhotoIndex(index, photos.length, -1);
  const next = stepPhotoIndex(index, photos.length, 1);

  // Nothing loaded after PHOTO_LOAD_TIMEOUT_MS: say so. A refused or stalled
  // connection does not always reach the image's onError. Cleared on load, on a
  // new photo or attempt, and on close (unmount).
  React.useEffect(() => {
    if (load.status !== 'loading') return undefined;
    const t = setTimeout(() => setLoad(photoTimedOut), PHOTO_LOAD_TIMEOUT_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setLoad closes over photoId only
  }, [load.status, load.attempt, photoId]);

  if (!photo) return null;
  const width = area?.width ?? win.width;
  const height = area?.height ?? win.height;
  const position = viewerPosition(index + 1, photos.length);
  const noun = viewerNoun(kind);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: c.paper }}>
        <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
          <IconChip
            icon={X}
            shape="circle"
            onPress={onClose}
            accessibilityLabel="Close photo viewer"
            minTap
          />
        </View>

        {/* The photo area: the space between the header and the bar, never covered. */}
        <View
          style={{ flex: 1 }}
          onLayout={(e) =>
            setArea({
              width: e.nativeEvent.layout.width,
              height: e.nativeEvent.layout.height,
            })
          }
        >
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
              key={`${photo.id}-${load.attempt}`}
              source={{ uri: photo.url }}
              style={{ width, height }}
              contentFit="contain"
              onLoad={() => setLoad(photoLoaded)}
              onError={() => setLoad(photoErrored)}
              accessibilityLabel={viewerCaption(index + 1, photos.length, kind)}
            />
          </ScrollView>

          {load.status === 'loading' ? (
            <View pointerEvents="none" style={styles.center}>
              <ActivityIndicator color={c.ink2} accessibilityLabel="Loading photo" />
            </View>
          ) : null}

          {load.status === 'failed' ? (
            <View style={[styles.center, { paddingHorizontal: 32, gap: 16 }]}>
              <Body size={14} style={{ textAlign: 'center' }}>
                {PHOTO_FAILED_MESSAGE}
              </Body>
              <Button
                variant="outline"
                wrap
                onPress={() => setLoad(photoRetried)}
                accessibilityLabel="Try again"
              >
                Try again
              </Button>
            </View>
          ) : null}
        </View>

        <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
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
            accessible
            accessibilityLabel={viewerCaption(index + 1, photos.length, kind)}
            style={[styles.caption, { borderColor: c.hair, backgroundColor: c.card }]}
          >
            {/* Position first and on its own line, so "2 of 2" always reads; no line cap. */}
            {position ? (
              <Mono size={11} tracking={0.08} upper color={c.ink} style={{ textAlign: 'center' }}>
                {position}
              </Mono>
            ) : null}
            <Mono size={11} tracking={0.08} upper color={c.ink2} style={{ textAlign: 'center' }}>
              {noun}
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
  header: { alignItems: 'flex-end', paddingHorizontal: 12, paddingBottom: 6 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
  },
  side: { width: 44, minHeight: 44 },
  navButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  caption: {
    flex: 1,
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 22,
    borderWidth: 1,
  },
});
