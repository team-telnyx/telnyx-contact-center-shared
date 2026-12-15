'use client';
import { SupervisorRefresh } from '@/components/contact-center/SupervisorPageLayout';

import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { Bot, ShieldCheck, Library, Globe, MessageCircle, Paperclip, Send, Square, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SectionRail } from '@/components/ui/section-rail';
import AIModels from '@/components/assistants/AIModels';
import { Dictation } from '@/components/profile/speech/Dictation';
import { speechPhrases, useSpeechPlayer } from '@/components/profile/speech/client';
import { Switch } from '@/components/ui/switch';
import { useUiText } from '@/components/i18n/use-ui-text';
import { isTextFilename, MAX_FILES, MAX_FILE_BYTES, TEXT_FILE_ACCEPT } from '@/lib/admin-chat/catalog.mjs';
import { emptyDraft, editDraft, promptVariables } from '@/lib/admin-chat/prompt-variables.mjs';
import { explicitPicture } from '@/lib/admin-chat/visual-request.mjs';
import { PromptEditor } from './PromptEditor';
import { PromptGroups } from './PromptGroups';
import { QueueChange } from './QueueChange';
import { Transcript } from './Transcript';

import { PromptLibrary } from './PromptLibrary';
import { useAuth } from '@/components/auth-provider';

import {ConnectionHelp} from './ConnectionHelp';
import {AccessPanel} from './AccessPanel';
const rail = [
  { id: 'chat', label: 'Chat with AI Agent', icon: Bot },
  { id: 'access', label: 'MCP access', icon: ShieldCheck },
  { id: 'library', label: 'Prompt library', icon: Library },
];
const endpoint = '/api/admin/administration-chat';


function IconButton({ label, children, ...props }) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}

export default function AdministrationChat({ proposalId,operationId,workspace='admin' }) {
  const {user,can} = useAuth();
  const SectionTitle = workspace === 'supervisor' ? 'h2' : 'h1';
  const workspaceEndpoint=endpoint+'?workspace='+workspace;
  const threadKey=workspace==='admin'?'cc-admin-chat-thread':'cc-copilot-'+workspace+'-thread';
  const transport=useMemo(()=>new DefaultChatTransport({api:workspaceEndpoint,prepareSendMessagesRequest:({body})=>({body})}),[workspaceEndpoint]);

  const [section,setSection]=useState(operationId?'access':'chat');
  const [linkedProposal, setLinkedProposal] = useState(null);
  const tUi = useUiText();
  const [models, setModels] = useState([]);
  const [model, setModel] = useState('');
  const [credential, setCredential] = useState('');
  const selectedModel = models.find(m => m.id === model);
  const [generator,setGenerator] = useState(null);
  const [imageMode,setImageMode] = useState(false);
  const image = Boolean(generator?.provider && imageMode);
  const credentialOptions = selectedModel?.credentialOptions || [];
  const needsChoice = selectedModel?.external && !selectedModel.configuredCredential && credentialOptions.length > 1;
  const available = image || (selectedModel?.credentialAvailable && (!needsChoice || credentialOptions.includes(credential)));
  const [loading, setLoading] = useState(true);
  const [initError, setInitError] = useState(false);
  const [loadKey, reload] = useState(0);
  const [draft, setDraft] = useState(emptyDraft);
  const { text } = draft;
  const [files, setFiles] = useState([]);
  const [reading, setReading] = useState(false);
  const [warning, setWarning] = useState('');
  const [search, setSearch] = useState(false);
  const player = useSpeechPlayer();
  const { enqueue } = player;
  const [autoplay, setAutoplay] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const narration = useRef(null);
  const narrate = useCallback((message, final) => {
    const turn = narration.current;
    if (!turn || message?.role !== 'assistant' || (turn.message && turn.message !== message.id)) return;
    turn.message = message.id;
    message.parts.forEach((part, index) => {
      if (part.type !== 'text') return;
      const offset = turn.offsets[index] || 0;
      const { phrases, consumed } = speechPhrases(part.text.slice(offset), final || part.state === 'done');
      turn.offsets[index] = offset + consumed;
      enqueue(phrases, message.id);
    });
  }, [enqueue]);
  const thread = useRef('');
  const parent = useRef(null);
  const editor = useRef(null);
  const picker = useRef(null);
  const { messages, setMessages, sendMessage, status, stop, error, clearError } = useChat({
    transport,
    onFinish: ({ message, isAbort, isError, isDisconnect }) => {
      if (!isAbort && !isError && !isDisconnect) {
        if (message.parts.some((p) => (p.type === 'text' && p.text) || p.type.startsWith('tool-') || p.type === 'data-generated-image'))
          parent.current = message.id;
        narrate(message, true);
      } else player.stop();
      narration.current = null;
    },
  });
  const busy = status === 'submitted' || status === 'streaming';

  useEffect(() => {
    if (status === 'streaming') narrate(messages.at(-1), false);
  }, [messages, status, narrate]);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/user/voice-settings', { signal: controller.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const { data } = await r.json();
        if (!controller.signal.aborted) {
          setAutoplay(data.autoplay);
          setVoiceReady(true);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  async function toggleVoice(next) {
    if (next) player.unlock();
    else {
      narration.current = null;
      player.stop();
    }
    setSavingVoice(true);
    try {
      const r = await fetch('/api/user/voice-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoplay: next }),
      });
      if (!r.ok) throw Error();
      setAutoplay(next);
    } catch {
      setWarning(tUi('Could not save voice settings.'));
    } finally {
      setSavingVoice(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setInitError(false);
      try {
        let id = sessionStorage.getItem(threadKey);
        if (!id) {
          id = crypto.randomUUID();
          sessionStorage.setItem(threadKey, id);
        }
        thread.current = id;
        const options = { signal: controller.signal, cache: 'no-store' };
        const results = await Promise.all([
          fetch(workspaceEndpoint + '&thread=' + encodeURIComponent(id), options),
          fetch(workspace==='admin'?'/api/ai/models?capability=administration-chat':workspaceEndpoint+'&models=1', options),
        ]);
        if (results.some((r) => !r.ok)) throw new Error();
        const [history, catalog] = await Promise.all(results.map((r) => r.json()));
        let proposal = null;
        if (proposalId) {
          const r = await fetch(endpoint + '/proposals/' + encodeURIComponent(proposalId), options);
          if (!r.ok) throw Error();
          proposal = await r.json();
        }
        if (controller.signal.aborted) return;
        setLinkedProposal(proposal);
        setMessages(history.messages);
        parent.current = history.messages.at(-1)?.id || null;
        const chatModels = catalog.models.filter(m=>!m.imageOnly);
        setGenerator(catalog.imageGeneration);
        setModels(chatModels);
        setModel(
          (current) => [current, catalog.default_model].find((id) => chatModels.some((m) => m.id === id)) || '',
        );
      } catch {
        if (!controller.signal.aborted) setInitError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    load();
    return () => controller.abort();
  }, [loadKey, setMessages, proposalId, workspaceEndpoint,threadKey,workspace]);

  const choose = (value, group, template) => {
    setDraft({ text: value, group, template, references: [] });
    editor.current?.focus();
  };
  async function attach(event) {
    const added = Array.from(event.target.files || []);
    event.target.value = '';
    if (!added.length) return;
    if (
      added.length + files.length > MAX_FILES ||
      added.some((f) => f.size > MAX_FILE_BYTES || !isTextFilename(f.name) || f.name.length > 180)
    ) {
      setWarning(tUi('Choose up to three text files of 24 KB each.'));
      return;
    }
    setReading(true);
    try {
      const parsed = await Promise.all(
        added.map(async (file) => ({
          name: file.name,
          text: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
        })),
      );
      if (parsed.some((f) => f.text.includes('\0'))) throw new Error();
      setFiles((current) => [...current, ...parsed]);
      setWarning('');
    } catch {
      setWarning(tUi('The attachment must contain UTF-8 text.'));
    } finally {
      setReading(false);
    }
  }
  const pictureRequest = selectedModel && !search && !files.length && !draft.template && explicitPicture(text);
  const canSend = selectedModel && !busy && !loading && !initError && !reading && !dictating && (available || pictureRequest) && text.trim();
  function submit(e) {
    e.preventDefault();
    if (!canSend) return;
    if(image && (files.length || draft.references.some(ref=>ref.kind !== 'flow') || draft.template || search)){
      setWarning(tUi('Use a standalone image prompt. Remove attachments, report parameters and web search.'));
      return;
    }
    if (draft.template && promptVariables(text, draft.group).length) {
      setWarning(tUi('Choose or type a value for each report parameter.'));
      return;
    }
    player.stop();
    narration.current = autoplay ? { offsets: {} } : null;
    if (autoplay) player.unlock();
    const question = text.trim();
    const leading = text.length - text.trimStart().length;
    const references = draft.references.map(ref => ({ ...ref, start: ref.start - leading }));
    const parts = [{ type: 'text', text: question }];
    if (files.length) parts.push({ type: 'data-attachments', data: files.map((f) => f.name) });
    clearError();
    sendMessage(
      { role: 'user', parts },
      { body: { thread: thread.current, parentId: parent.current, model, image, credential: credentialOptions.includes(credential) ? credential : undefined, text: question, files, search, references, reportTemplate: draft.template, edited: Boolean(draft.edited), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } },
    );
    setDraft(emptyDraft);
    setFiles([]);
    setWarning('');
  }

  return (
    <div className="grid h-full min-h-0 min-w-0 grid-cols-[68px_minmax(0,1fr)] gap-2 p-2 sm:grid-cols-[100px_minmax(0,1fr)] sm:gap-3 sm:p-3">
      <SectionRail items={rail} activeId={section} onSelect={setSection} ariaLabel="AI Copilot" className="bg-card" />
      {section==='library'?<PromptLibrary key={[user?.id,workspace,can('administration_chat:prompts.manage')].join('/')} workspace={workspace}/>:section==='access'?<AccessPanel operationId={operationId} workspace={workspace}/>:<section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card shadow-sm">
        {workspace === 'supervisor' && (
          <SupervisorRefresh
            loading={loading}
            disabled={busy}
            onClick={() => {
              clearError();
              reload((n) => n + 1);
            }}
          />
        )}
        <SectionTitle className="flex shrink-0 items-center gap-2 px-4 py-4 text-base font-semibold sm:px-6">
          <MessageCircle className="size-5 text-emerald-500" />
          {tUi('Conversation')}
        </SectionTitle>
        {!loading && !initError && linkedProposal && (
          <div className="mx-4 max-h-[35%] overflow-y-auto">
            <QueueChange key={linkedProposal.id} proposal={linkedProposal} />
          </div>
        )}
        {loading ? (
          <div className="flex-1 space-y-3 px-5">
            <Skeleton className="ms-auto h-10 w-1/2" />
            <Skeleton className="h-16 w-2/3" />
          </div>
        ) : (
          <Transcript
            messages={messages}
            busy={busy}
            playing={player.playing}
            onSpeak={(content, id) => {
              narration.current = null;
              if (player.playing === id) player.stop();
              else player.play(content, id);
            }}
          />
        )}
        <form
          onSubmit={submit}
          className="flex max-h-[65%] min-w-0 shrink-0 flex-col gap-2 overflow-y-auto border-t p-3 sm:p-4"
        >
          <PromptGroups workspace={workspace} onChoose={choose} />
          {(initError || error || warning) && (
            <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
              {warning ||
                (initError
                  ? tUi('Could not load the conversation or model catalog.')
                  : tUi('The AI request failed. Please try again.'))}
              {!warning && workspace !== 'supervisor' && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    clearError();
                    reload((n) => n + 1);
                  }}
                >
                  {tUi('Reload')}
                </Button>
              )}
            </div>
          )}
          <div className="rounded-xl border bg-background">
            {files.length > 0 && (
              <div className="flex flex-wrap gap-2 px-3 pt-2">
                {files.map((f, i) => (
                  <button
                    type="button"
                    key={i}
                    onClick={() => setFiles((items) => items.filter((_, n) => n !== i))}
                    className="flex max-w-full items-center gap-1 rounded border px-2 py-1 text-xs"
                    aria-label={tUi('Remove {value0}', { value0: f.name })}
                  >
                    <span className="truncate">{f.name}</span>
                    <X className="size-3" />
                  </button>
                ))}
              </div>
            )}
            <PromptEditor workspace={workspace} draft={draft} setDraft={setDraft} editor={editor}>
              <div className="absolute end-1 top-0">
                <Dictation
                  disabled={busy}
                  onActive={setDictating}
                  onStart={() => {
                    narration.current = null;
                    player.stop();
                  }}
                  onFinal={(delta) => setDraft(current => editDraft(current, (current.text ? current.text + ' ' + delta : delta).slice(0, 4000)))}
                />
              </div>
            </PromptEditor>
            <div className="flex flex-wrap items-center gap-1 border-t p-1">
              <input ref={picker} type="file" accept={TEXT_FILE_ACCEPT} multiple hidden onChange={attach} />
              <IconButton
                label={tUi('Attach text files')}
                disabled={reading || busy}
                onClick={() => picker.current?.click()}
              >
                <Paperclip />
              </IconButton>
              {workspace==='admin'&&<Button
                type="button"
                variant={search && !draft.template ? 'secondary' : 'ghost'}
                disabled={Boolean(draft.template)}
                size="sm"
                className="px-2 sm:px-3"
                aria-pressed={search && !draft.template}
                title={tUi('Search the public web with your question')}
                onClick={() => setSearch((v) => !v)}
              >
                <Globe />
                <span className="sr-only sm:not-sr-only">{tUi('Search')}</span>
              </Button>}
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <div className="w-44 min-w-0">
                  {loading ? (
                    <Skeleton className="h-8 w-full" />
                  ) : (
                    <AIModels
                      models={models}
                      value={model}
                      onValueChange={value => {setCredential('');setModel(value);}}
                      disabled={initError || busy}
                      triggerClassName="w-full min-w-0 overflow-hidden"
                      contentClassName="w-64 max-w-[calc(100vw-1rem)]"
                      emptyMessage="No supported chat models are available."
                    />
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5 text-xs">
                  <Switch
                    id="chat-autoplay"
                    checked={autoplay}
                    disabled={!voiceReady || savingVoice}
                    onCheckedChange={toggleVoice}
                  />
                  <label htmlFor="chat-autoplay" className="cursor-pointer">
                    {tUi('Read replies aloud')}
                  </label>
                </div>
              </div>
              {generator?.provider && <Button size="sm" type="button" variant={image?'secondary':'ghost'} aria-pressed={image}
                disabled={busy} onClick={()=>setImageMode(!image)}>
                {tUi('Image generation')}
              </Button>}
              {!image && selectedModel?.external && (needsChoice || credentialOptions.length > 1) && <label className="flex items-center gap-1 text-xs">
                {tUi('Integration key')}<select className="max-w-48 rounded border bg-background p-1" value={credential} onChange={e=>setCredential(e.target.value)}>
                  <option value="">{selectedModel.configuredCredential ? tUi('Default') : tUi('Select an integration key')}</option>
                  {credentialOptions.map(ref=><option key={ref} value={ref}>{ref}</option>)}</select></label>}
              {!image && selectedModel && !selectedModel.credentialAvailable && <span role="status" className="text-xs text-muted-foreground">{tUi('Configure a Telnyx integration key for {value0} to use this model.',{value0:selectedModel.raw.owned_by})}</span>}
              <div className="ms-auto flex items-center gap-1">
                <ConnectionHelp workspace={workspace}/>
                <IconButton
                  label={tUi('Clear input')}
                  disabled={!text && !files.length}
                  onClick={() => {
                    setDraft(emptyDraft);
                    setFiles([]);
                    setWarning('');
                  }}
                >
                  <Trash2 />
                </IconButton>
                {busy ? (
                  <IconButton
                    label={tUi('Stop response')}
                    onClick={() => {
                      narration.current = null;
                      player.stop();
                      stop();
                    }}
                  >
                    <Square />
                  </IconButton>
                ) : (
                  <Button
                    type="submit"
                    size="icon"
                    disabled={!canSend}
                    aria-label={tUi('Send message')}
                    title={tUi('Send message')}
                  >
                    <Send />
                  </Button>
                )}
              </div>
            </div>
            {player.failed && (
              <p role="alert" className="px-3 text-xs text-destructive">
                {tUi('Speech playback failed. Check your voice settings and try again.')}
              </p>
            )}
          </div>
        </form>
      </section>}
    </div>
  );
}
