"use client";
import { useUiText } from '@/components/i18n/use-ui-text';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import ChatAttachments from './ChatAttachments';
import { useVisualMedia } from '@/hooks/use-visual-media';
import { visualPhotoURL } from '@/lib/ai/conversation-content.mjs';

export function VisualMediaState({ loading, error, retry }) {
  const tUi = useUiText();
  if (loading) return <div role="status" aria-label={tUi("Loading photos")} className="flex gap-2 py-2"><Skeleton className="h-24 w-32"/><Skeleton className="h-24 w-32"/></div>;
  if (error) return <div role="alert" className="space-y-2 text-sm text-muted-foreground"><p>{tUi("Photos could not be loaded. The conversation is still available.")}</p><Button size="sm" variant="outline" onClick={retry}>{tUi("Retry")}</Button></div>;
  return null;
}

export function VisualPhotoItems({ images, callControlId }) {
  const tUi = useUiText();
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-3" onClick={e => e.stopPropagation()}>
    {images.map((image, index) => <div key={image.id || image.url} className="min-w-0 space-y-1">
      <ChatAttachments files={[{ id: image.id, name: `${tUi("Photo {value0}", { value0: index + 1 })}.jpg`, content_type: 'image/jpeg', byte_size: image.byteLength,
        url: image.previewUrl || (callControlId && image.origin !== 'provider' ? visualPhotoURL(callControlId, image.id, 'original') : image.url),
        thumbnailUrl: image.url || visualPhotoURL(callControlId, image.id),
      }]}/>
      {image.capturedAt && <p className="text-xs text-muted-foreground"><time dateTime={image.capturedAt}>{new Date(image.capturedAt).toLocaleString(tUi.locale)}</time>{' · '}{image.source === 'glasses' ? tUi("Meta Glasses") : tUi("iPhone")}</p>}
    </div>)}
  </div>;
}

export default function VisualPhotoGallery({ callControlId }) {
  const tUi = useUiText();
  const media = useVisualMedia(callControlId);
  if (!callControlId) return <p className="text-sm text-muted-foreground">{tUi("Photo archive is not linked to this interaction.")}</p>;
  if (media.loading || media.error) return <VisualMediaState {...media}/>;
  if (!media.data?.images?.length) return <p className="text-sm text-muted-foreground">{tUi("No archived photos for this interaction.")}</p>;
  const current = media.data.images.filter(p => p.inConversation), earlier = media.data.images.filter(p => !p.inConversation);
  return <div className="w-full min-w-0 space-y-3" data-testid="visual-photo-gallery">
    <p className="text-xs text-muted-foreground">{tUi("Archived photos are evidence to review, not a completed assessment.")}</p>
    {current.length > 0 && <section className="space-y-2"><p className="text-xs font-medium">{tUi("This conversation")} · {current.length}</p><VisualPhotoItems images={current} callControlId={callControlId}/></section>}
    {earlier.length > 0 && <section className="space-y-2"><p className="text-xs font-medium">{tUi("Earlier case photos")} · {earlier.length}</p><VisualPhotoItems images={earlier} callControlId={callControlId}/></section>}
  </div>;
}
