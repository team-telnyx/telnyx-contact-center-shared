'use client';
import {useState} from 'react';
import {Copy,Download} from 'lucide-react';
import {notify} from '@/components/ToastNotify';
import {Button} from '@/components/ui/button';
import {useUiText} from '@/components/i18n/use-ui-text';

export function GeneratedImage({id,model}) {
  const tUi=useUiText();
  const url='/api/admin/administration-chat/images/'+encodeURIComponent(id);
  const [failed,setFailed]=useState(false);
  async function copy() {
    try {
      const png=fetch(url).then(response=>{if(!response.ok)throw Error();return response.blob();});
      await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
      notify({title:tUi('Image copied'),variant:'success'});
    } catch {notify({title:tUi('Could not copy image'),variant:'error'});}
  }
  if(failed)return <p role="status">{tUi('Image unavailable')}</p>;
  return <figure className="my-2 max-w-xl">
    <picture style={{ display: "contents" }}><img decoding="async" alt={tUi('Image generated with {value0}',{value0:model})} src={url} onError={()=>setFailed(true)} className="max-h-96 max-w-full rounded-xl object-contain"/></picture>
    <figcaption className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
      {model}
      <Button type="button" size="icon-sm" variant="ghost" aria-label={tUi('Copy image')} onClick={copy}><Copy/></Button>
      <Button asChild size="icon-sm" variant="ghost"><a href={url} download={'copilot-'+id+'.png'} aria-label={tUi('Download image')}><Download/></a></Button>
    </figcaption>
  </figure>;
}
