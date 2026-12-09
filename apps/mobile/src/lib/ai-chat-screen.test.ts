import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { parseTsx, readSource } from './__fixtures__/jsx-touch-audit';
import { screenFunction } from './__fixtures__/screen-functions';
import { buildChatRequestBody, ChatFailure, chatRefusalSentence, parseChatStream } from './ai-chat';
import {
  ASSISTANT_ISBN_LIST_TOO_LONG,
  attachTooLarge,
  attachTooLargeSentence,
  isbnListTooLong,
  PHOTO_NOT_READ,
  PHOTO_READ_TOOK_TOO_LONG,
  pdfListMessage,
  pdfNoIsbns,
  pdfNotRead,
  pdfRefusalSentence,
  pdfUploadName,
  photoRefusalSentence,
} from './ai-chat-photo-list';
import { CONNECTION_FAILURE_COPY } from './connection-copy';

/**
 * THE PHONE AI CHAT SCREEN, RUN (docket B75 review). send(), startNewChat()
 * and attachPhoto() are app/ai/chat.tsx's own code (screen-functions.ts).
 * React's state and refs are modelled here, and the server, the photo picker
 * and the upload are stubs that each test answers when it chooses.
 *
 * Two messages can be on their way at once. Send stays enabled while a
 * book-list photo uploads, and the photo's message goes out when the upload
 * ends, from the send() of the render the upload started in. Each send
 * cleared the screen's one busy flag when its own answer landed, so New chat
 * (+) showed while the other answer was still on its way. And an answer
 * applied itself to whatever chat was on screen when it landed: after New
 * chat, the photo's late answer put the old chat's session id back, so the
 * next message went on in the old chat (on the web too), and a late failure
 * showed Chat error in the new chat.
 */

const CHAT = 'app/ai/chat.tsx';
const SOURCE = parseTsx(readSource(path.resolve(__dirname, '../..', CHAT)), CHAT);

const OLD = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const NEW = '0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d';

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  tools?: { name: string; ok: boolean }[];
  streaming?: boolean;
}

interface ScreenState {
  turns: Turn[];
  input: string;
  busy: boolean;
  uploading: boolean;
}

/** What fetch resolves with: as much of a Response as send() reads. */
interface Answer {
  ok: boolean;
  status: number;
  statusText: string;
  text: () => Promise<string>;
}

interface SentRequest {
  body: Record<string, unknown>;
  answer: (res: Answer) => void;
  drop: (err: Error) => void;
}

/** A ref's start value: the screen starts each one as a literal. */
function literal(node: ts.Expression | undefined): unknown {
  if (!node) return undefined;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  throw new Error(`a ref in ${CHAT} starts as ${node.getText(SOURCE)}: model it here`);
}

/** Every `React.useRef(...)` of the screen, as it starts: one set per mount. */
function screenRefs(): Record<string, { current: unknown }> {
  const refs: Record<string, { current: unknown }> = {};
  const visit = (n: ts.Node): void => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      n.initializer.expression.getText(SOURCE) === 'React.useRef'
    ) {
      refs[n.name.text] = { current: literal(n.initializer.arguments[0]) };
    }
    ts.forEachChild(n, visit);
  };
  visit(SOURCE);
  return refs;
}

/**
 * Whether the screen shows New chat (+): its condition,
 * `turns.length > 0 && !busy && !uploading`, whose text
 * workspace-screens-structure.test.ts pins.
 */
const newChatShown = (s: ScreenState) => s.turns.length > 0 && !s.busy && !s.uploading;

/** The route's answer: one JSON event per line. */
const ndjson = (...events: unknown[]) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;

/** An answer naming its session first and in `done`, as the route streams it. */
const answered = (text: string, sessionId: string): Answer => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  text: async () =>
    ndjson(
      { type: 'session', id: sessionId },
      { type: 'text', delta: text },
      { type: 'done', sessionId, reply: text, toolCallsUsed: [] },
    ),
});

/** A refusal, as the route answers one (a JSON body, no stream). */
const refused = (status: number, body: Record<string, string>): Answer => ({
  ok: false,
  status,
  statusText: '',
  text: async () => JSON.stringify(body),
});

const RATE_LIMITED = 'Too many AI chat requests. Slow down for a moment.';

/** Lets every await the screen is in finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One mounted chat screen: its state, its refs and what it sent. */
function chatScreen(opts: { pdf?: { name: string; size?: number } } = {}) {
  const state: ScreenState = { turns: [], input: '', busy: false, uploading: false };
  const refs = screenRefs();
  const requests: SentRequest[] = [];
  const uploads: ((isbns: string[]) => void)[] = [];
  const uploadFailures: ((err: Error) => void)[] = [];
  const uploadRefusals: ((status: number, body: unknown) => void)[] = [];
  const alerts: string[][] = [];
  const notifyUnauthorized = vi.fn();
  const posted: { fileName: string; contentType: string; uri: string }[] = [];
  let resizes = 0;

  function setter<K extends keyof ScreenState>(key: K) {
    return (next: ScreenState[K] | ((prev: ScreenState[K]) => ScreenState[K])) => {
      state[key] =
        typeof next === 'function'
          ? (next as (prev: ScreenState[K]) => ScreenState[K])(state[key])
          : next;
    };
  }

  const stubs = {
    API_BASE: 'https://app.example.test',
    orgHeader: async () => ({}),
    supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
    fetch: (_url: string, init: { body: string }) =>
      new Promise<Answer>((answer, drop) => {
        requests.push({ body: JSON.parse(init.body) as Record<string, unknown>, answer, drop });
      }),
    notifyUnauthorized,
    buildChatRequestBody,
    ChatFailure,
    chatRefusalSentence,
    parseChatStream,
    CONNECTION_FAILURE_COPY,
    isbnListTooLong,
    ASSISTANT_ISBN_LIST_TOO_LONG,
    PHOTO_NOT_READ,
    photoRefusalSentence,
    attachTooLarge,
    attachTooLargeSentence,
    pdfListMessage,
    pdfNoIsbns,
    pdfNotRead,
    pdfRefusalSentence,
    pdfUploadName,
    DocumentPicker: {
      getDocumentAsync: async () => ({
        canceled: false,
        assets: [
          {
            uri: 'file:///cache/list.pdf',
            name: opts.pdf?.name,
            size: opts.pdf?.size,
            mimeType: 'application/pdf',
          },
        ],
      }),
    },
    scrollToBottom: () => undefined,
    Alert: {
      alert: (
        title: string,
        message?: string,
        buttons?: { text: string; onPress?: () => void }[],
      ) => {
        // The photo flow asks where the photo comes from: the library, or a PDF.
        const library = buttons?.find(
          (b) => b.text === (opts.pdf ? 'Choose a PDF' : 'Choose from library'),
        );
        if (library) library.onPress?.();
        else alerts.push([title, message ?? '']);
      },
    },
    ImagePicker: {
      MediaTypeOptions: { Images: 'Images' },
      requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
      launchImageLibraryAsync: async () => ({
        canceled: false,
        assets: [{ uri: 'file:///booklist.jpg' }],
      }),
    },
    resizeForUpload: async () => {
      resizes += 1;
      return { uri: 'file:///booklist-small.jpg', ext: 'jpg' };
    },
    postMultipart: (_url: string, args: { files: { fileName: string; contentType: string; uri: string }[] }) =>
      new Promise((resolve, reject) => {
        posted.push(args.files[0]!);
        uploadFailures.push(reject);
        uploads.push((isbns) =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({ isbns, totalFound: isbns.length }),
          }),
        );
        uploadRefusals.push((status, body) =>
          resolve({ ok: false, status, json: async () => body }),
        );
      }),
  };

  /** The handlers one render of the screen made: its values, the mount's refs and setters. */
  function render() {
    const deps: Record<string, unknown> = {
      ...stubs,
      ...refs,
      turns: state.turns,
      input: state.input,
      busy: state.busy,
      uploading: state.uploading,
      setTurns: setter('turns'),
      setInput: setter('input'),
      setBusy: setter('busy'),
      setUploading: setter('uploading'),
    };
    const send = screenFunction<(text?: string) => Promise<void>>(CHAT, 'send', deps);
    return {
      send,
      startNewChat: screenFunction<() => void>(CHAT, 'startNewChat', deps),
      attachPhoto: screenFunction<() => Promise<void>>(CHAT, 'attachPhoto', { ...deps, send }),
      newChatShown: newChatShown(state),
    };
  }

  /** The person types `text` and presses Send (send() refuses while busy, as Send is disabled). */
  async function sendTyped(text: string) {
    state.input = text;
    void render().send();
    await settle();
  }

  return {
    state,
    refs,
    requests,
    uploads,
    uploadFailures,
    uploadRefusals,
    alerts,
    posted,
    resizes: () => resizes,
    notifyUnauthorized,
    render,
    sendTyped,
  };
}

/**
 * A chat that holds a session (OLD), then the race: a photo upload starts, a
 * typed message is sent while it uploads, the upload ends and the photo's
 * message goes out, and the typed message's answer lands first. The photo's
 * request (requests[2]) is still on its way.
 */
async function photoRace() {
  const screen = chatScreen();
  await screen.sendTyped("What's low at our biggest warehouse?");
  screen.requests[0]!.answer(answered('Three items are low.', OLD));
  await settle();
  expect(screen.refs.sessionRef!.current).toBe(OLD);
  expect(screen.render().newChatShown).toBe(true);

  // The upload starts from this render, and Send is pressed while it runs.
  const upload = screen.render().attachPhoto();
  await settle();
  expect(screen.state.uploading).toBe(true);
  await screen.sendTyped('Show me POs that are overdue.');

  // The upload ends: the photo's message goes out too, in the same chat.
  screen.uploads[0]!(['9780000000002', '9780000000019']);
  await upload;
  await settle();
  expect(screen.state.uploading).toBe(false);
  expect(screen.requests.map((r) => r.body.sessionId)).toEqual([undefined, OLD, OLD]);
  expect(screen.requests[2]!.body.message).toMatch(
    /^I uploaded a photo of a book list\. Please add these 2 books by ISBN:\n/,
  );

  // The typed message's answer lands first.
  screen.requests[1]!.answer(answered('Two purchase orders are overdue.', OLD));
  await settle();
  return screen;
}

describe('the AI chat screen while two messages are on their way', () => {
  it('stays busy, with New chat hidden, until the last answer is in', async () => {
    const screen = await photoRace();
    expect(screen.state.busy).toBe(true);
    expect(screen.render().newChatShown).toBe(false);

    screen.requests[2]!.answer(answered('Added 2 books.', OLD));
    await settle();
    expect(screen.state.busy).toBe(false);
    expect(screen.render().newChatShown).toBe(true);
    expect(screen.refs.sessionRef!.current).toBe(OLD);
    expect(screen.alerts).toEqual([]);
  });

  // New chat is only offered while nothing is on its way, but a tap the
  // screen takes before it has drawn the chip away still runs startNewChat.
  it("an answer that lands after New chat stays the old chat's: the next message starts a chat of its own", async () => {
    const screen = await photoRace();
    screen.render().startNewChat();
    expect(screen.state.turns).toEqual([]);

    screen.requests[2]!.answer(answered('Added 2 books.', OLD));
    await settle();
    expect(screen.refs.sessionRef!.current).toBeNull();
    expect(screen.state.turns).toEqual([]);
    expect(screen.state.busy).toBe(false);
    expect(screen.alerts).toEqual([]);

    await screen.sendTyped('How many Chromebooks did we receive this month?');
    expect(screen.requests[3]!.body).toEqual({
      message: 'How many Chromebooks did we receive this month?',
    });
    screen.requests[3]!.answer(answered('Twelve Chromebooks.', NEW));
    await settle();
    expect(screen.state.turns).toEqual([
      { role: 'user', content: 'How many Chromebooks did we receive this month?' },
      { role: 'assistant', content: 'Twelve Chromebooks.', tools: [], streaming: false },
    ]);
    expect(screen.refs.sessionRef!.current).toBe(NEW);
  });

  // So the old chat's answer never meets a message of the new chat: it can
  // neither fill that message's bubble nor end its wait.
  it("after New chat, Send waits until the old chat's last answer is in", async () => {
    const screen = await photoRace();
    screen.render().startNewChat();
    await screen.sendTyped('How many Chromebooks did we receive this month?');
    expect(screen.requests).toHaveLength(3);
    expect(screen.state.busy).toBe(true);
    expect(screen.render().newChatShown).toBe(false);

    screen.requests[2]!.answer(answered('Added 2 books.', OLD));
    await settle();
    expect(screen.state.busy).toBe(false);
    await screen.sendTyped('How many Chromebooks did we receive this month?');
    expect(screen.requests[3]!.body).toEqual({
      message: 'How many Chromebooks did we receive this month?',
    });
  });

  it('a refusal or a lost answer after New chat is not said in the new chat', async () => {
    for (const fail of [
      (r: SentRequest) => r.answer(refused(429, { error: 'rate_limited', message: RATE_LIMITED })),
      (r: SentRequest) => r.drop(new TypeError('Network request failed')),
    ]) {
      const screen = await photoRace();
      screen.render().startNewChat();
      fail(screen.requests[2]!);
      await settle();
      expect(screen.alerts).toEqual([]);
      expect(screen.state.turns).toEqual([]);
      expect(screen.state.busy).toBe(false);
      expect(screen.refs.sessionRef!.current).toBeNull();
    }
  });

  // The account probe is about the account, not the chat.
  it('a 401 that lands after New chat still asks for the account probe', async () => {
    const screen = await photoRace();
    screen.render().startNewChat();
    screen.requests[2]!.answer(refused(401, { error: 'unauthorized' }));
    await settle();
    expect(screen.notifyUnauthorized).toHaveBeenCalledWith({ status: 401 });
    expect(screen.alerts).toEqual([]);
  });

  it('without New chat, a late refusal is said in the chat it was sent in', async () => {
    const screen = await photoRace();
    screen.requests[2]!.answer(refused(429, { error: 'rate_limited', message: RATE_LIMITED }));
    await settle();
    expect(screen.alerts).toEqual([['Chat error', RATE_LIMITED]]);
    expect(screen.state.busy).toBe(false);
    expect(screen.refs.sessionRef!.current).toBe(OLD);
  });
});

const isbns = (n: number) => Array.from({ length: n }, (_, i) => `97800000${String(i).padStart(5, '0')}`);

describe('the AI chat screen with a photographed list', () => {
  it('a list of 20 ISBNs is sent as one message, as before', async () => {
    const screen = chatScreen();
    const upload = screen.render().attachPhoto();
    await settle();
    screen.uploads[0]!(isbns(20));
    await upload;
    await settle();
    expect(screen.requests).toHaveLength(1);
    expect(screen.requests[0]!.body.message).toMatch(/^I uploaded a photo of a book list\. Please add these 20 books by ISBN:\n/);
    expect(screen.alerts).toEqual([]);
  });

  it('a list of 50 is sent; 60 shows the web sentence and sends nothing', async () => {
    const fifty = chatScreen();
    const a = fifty.render().attachPhoto();
    await settle();
    fifty.uploads[0]!(isbns(50));
    await a;
    await settle();
    expect(fifty.requests).toHaveLength(1);

    const sixty = chatScreen();
    const b = sixty.render().attachPhoto();
    await settle();
    sixty.uploads[0]!(isbns(60));
    await b;
    await settle();
    expect(sixty.requests).toHaveLength(0);
    expect(sixty.state.turns).toEqual([]);
    expect(sixty.state.uploading).toBe(false);
    expect(sixty.alerts).toEqual([['List too long', ASSISTANT_ISBN_LIST_TOO_LONG]]);
  });

  it('a photo that gets no answer says the plain sentence, never the system\'s words', async () => {
    const screen = chatScreen();
    const upload = screen.render().attachPhoto();
    await settle();
    screen.uploadFailures[0]!(new TypeError('Network request failed'));
    await upload;
    await settle();
    expect(screen.alerts).toEqual([['Upload failed', PHOTO_NOT_READ]]);
    expect(screen.state.uploading).toBe(false);
    expect(screen.requests).toHaveLength(0);
  });

  it('a gateway that gave up says it took too long; a sentence of the server is kept', async () => {
    const slow = chatScreen();
    const a = slow.render().attachPhoto();
    await settle();
    slow.uploadRefusals[0]!(504, null);
    await a;
    await settle();
    expect(slow.alerts).toEqual([['Upload failed', PHOTO_READ_TOOK_TOO_LONG]]);

    const refused = chatScreen();
    const b = refused.render().attachPhoto();
    await settle();
    refused.uploadRefusals[0]!(400, { message: 'That file is not an image.' });
    await b;
    await settle();
    expect(refused.alerts).toEqual([['Upload failed', 'That file is not an image.']]);
  });
});

describe('the AI chat screen holds Send while a photo uploads', () => {
  it('Send is disabled, and drawn recessed, while uploading', () => {
    const code = readFileSync(path.resolve(__dirname, '../..', CHAT), 'utf8');
    expect(code).toContain('disabled={!canSendChat(input, busy, uploading)}');
    expect(code).toContain('accessibilityState={{ disabled: !canSendChat(input, busy, uploading), busy }}');
    expect(code).toContain('backgroundColor: canSendChat(input, busy, uploading) ? c.ink : c.sunk');
  });
});

describe('the AI chat screen with a PDF of a book list (F5-4)', () => {
  it('uploads the PDF as it is, unresized, and sends its ISBNs in one message', async () => {
    const screen = chatScreen({ pdf: { name: 'Spring list.pdf', size: 2 * 1024 * 1024 } });
    const upload = screen.render().attachPhoto();
    await settle();
    expect(screen.posted).toEqual([
      { field: 'file', uri: 'file:///cache/list.pdf', fileName: 'Spring list.pdf', contentType: 'application/pdf' },
    ]);
    expect(screen.resizes()).toBe(0);
    screen.uploads[0]!(isbns(3));
    await upload;
    await settle();
    expect(screen.requests).toHaveLength(1);
    expect(screen.requests[0]!.body.message).toBe(pdfListMessage(isbns(3)));
    expect(screen.state.uploading).toBe(false);
    expect(screen.alerts).toEqual([]);
  });

  it('a PDF over 10 MB is refused before anything is uploaded, with the route sentence', async () => {
    const size = 12.5 * 1024 * 1024;
    const screen = chatScreen({ pdf: { name: 'big.pdf', size } });
    await screen.render().attachPhoto();
    await settle();
    expect(screen.posted).toEqual([]);
    expect(screen.alerts).toEqual([['Upload failed', attachTooLargeSentence(size)]]);
    expect(screen.state.uploading).toBe(false);
  });

  it('says the web sentences, naming the file: no answer, no ISBNs, a list over 50', async () => {
    const lost = chatScreen({ pdf: { name: 'a.pdf', size: 1000 } });
    const a = lost.render().attachPhoto();
    await settle();
    lost.uploadFailures[0]!(new TypeError('Network request failed'));
    await a;
    expect(lost.alerts).toEqual([['Upload failed', pdfNotRead('a.pdf')]]);

    const empty = chatScreen({ pdf: { name: 'b.pdf', size: 1000 } });
    const b = empty.render().attachPhoto();
    await settle();
    empty.uploads[0]!([]);
    await b;
    expect(empty.alerts).toEqual([['No ISBNs found', pdfNoIsbns('b.pdf')]]);

    const long = chatScreen({ pdf: { name: 'c.pdf', size: 1000 } });
    const c = long.render().attachPhoto();
    await settle();
    long.uploads[0]!(isbns(60));
    await c;
    expect(long.alerts).toEqual([['List too long', ASSISTANT_ISBN_LIST_TOO_LONG]]);
    expect(long.requests).toHaveLength(0);
  });

  it("a refusal says the server's sentence, or the file's own", async () => {
    const screen = chatScreen({ pdf: { name: 'd.pdf', size: 1000 } });
    const a = screen.render().attachPhoto();
    await settle();
    screen.uploadRefusals[0]!(500, null);
    await a;
    expect(screen.alerts).toEqual([['Upload failed', pdfRefusalSentence(500, null, 'd.pdf')]]);
  });

  it('the Paperclip offers a PDF beside the photo choices, and its label names both', () => {
    const code = readFileSync(path.resolve(__dirname, '../..', CHAT), 'utf8');
    expect(code).toContain("text: 'Choose a PDF'");
    expect(code).toContain('accessibilityLabel="Attach a book-list photo or PDF"');
  });
});
