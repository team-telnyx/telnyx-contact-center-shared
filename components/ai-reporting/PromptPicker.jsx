'use client';
import {useId,useRef,useState} from 'react';
import {IconCheck,IconChevronDown,IconFileText,IconSparkles} from '@tabler/icons-react';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from '@/components/ui/select';
import {Popover,PopoverTrigger,PopoverContent} from '@/components/ui/popover';
import {Command,CommandInput,CommandList,CommandEmpty,CommandItem} from '@/components/ui/command';
import {useUiText} from '@/components/i18n/use-ui-text';
import {REPORT_PROMPTS} from '@/lib/ai-reporting/prompt-templates.mjs';

export default function PromptPicker({datasets,dataset,templates,disabled,onChoose}) {
  const tUi=useUiText(),id=useId(),pending=useRef(null),[type,setType]=useState(dataset),[selected,setSelected]=useState(null),[open,setOpen]=useState(false);
  const choices=templates.filter(t=>t.dataset===type&&REPORT_PROMPTS[t.id]);
  return <section className="space-y-3 rounded-xl border bg-background p-3" data-testid="prompt-picker">
    <div className="flex items-center gap-2 text-sm font-semibold"><IconSparkles className="size-4 text-emerald-600"/>{tUi('Start with an instruction')}</div>
    <div className="space-y-1.5"><Label htmlFor={id+'-type'} className="text-xs">{tUi('Statistics type')}</Label><Select value={type} disabled={disabled} onValueChange={value=>{setType(value);setSelected(null);}}><SelectTrigger id={id+'-type'} data-testid="prompt-type" className="w-full"><SelectValue/></SelectTrigger><SelectContent>{datasets.map(d=><SelectItem key={d.id} value={d.id} data-prompt-dataset={d.id}>{tUi(d.label)}</SelectItem>)}</SelectContent></Select></div>
    <div className="space-y-1.5"><Label htmlFor={id+'-template'} className="text-xs">{tUi('Instruction template')} <span className="font-normal text-muted-foreground">({choices.length})</span></Label>
      <Popover open={open} onOpenChange={setOpen}><PopoverTrigger asChild><Button id={id+'-template'} data-testid="prompt-template-menu" type="button" variant="outline" disabled={disabled} className="w-full min-w-0 justify-between font-normal"><IconFileText className="size-4 shrink-0 text-emerald-600"/><span className="min-w-0 flex-1 truncate text-left">{selected?tUi(selected.title):tUi('Browse instructions')}</span><IconChevronDown className="size-4 shrink-0"/></Button></PopoverTrigger>
        <PopoverContent align="end" className="w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-2rem)] p-0" onCloseAutoFocus={e=>{if(pending.current!==null){e.preventDefault();onChoose(pending.current);pending.current=null;}}}><Command><CommandInput placeholder={tUi('Search instructions…')}/><CommandList aria-label={tUi('Instruction templates')}><CommandEmpty>{tUi('No instructions match your search.')}</CommandEmpty>{choices.map(template=><CommandItem key={template.id} data-prompt-template={template.id} value={tUi(template.title)+' '+tUi(template.description)} onSelect={()=>{setSelected(template);pending.current=tUi(REPORT_PROMPTS[template.id]);setOpen(false);}} className="items-start gap-2 px-3 py-3"><IconFileText className="mt-0.5 size-4 shrink-0 text-emerald-600"/><span className="min-w-0"><span className="block text-sm font-medium">{tUi(template.title)}</span><span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{tUi(template.description)}</span></span>{selected?.id===template.id&&<IconCheck className="mt-0.5 size-4 shrink-0 text-emerald-600"/>}</CommandItem>)}</CommandList></Command></PopoverContent>
      </Popover>
    </div>
    <p className="text-xs leading-relaxed text-muted-foreground">{tUi('Choose an instruction to fill the message below. Edit it, then select Generate report to send. Selecting another instruction replaces the draft.')}</p>
  </section>;
}
