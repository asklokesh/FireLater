/**
 * Assistant conversation, shared by the drawer and the /assistant page. Only the
 * provider and model choice are persisted; the transcript stays in memory.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { aiApi, type ChatMessage, type Decisions, type PendingAction } from '@/lib/ai';
import { getErrorMessage } from '@/lib/errorMessages';
import type { AiProvider } from '@/lib/aiKeys';

export const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5',
  openrouter: 'openrouter/auto',
};

/** Safety net only: the server stops a runaway conversation earlier. */
const MAX_STEPS = 50;

const UNKNOWN_OUTCOME =
  'The connection failed while this was running, so its outcome is unknown. Check before trying again.';

interface AssistantState {
  open: boolean;
  provider: AiProvider;
  models: Record<AiProvider, string>;
  owner: string | null;
  messages: ChatMessage[];
  pending: PendingAction[];
  busy: boolean;
  stopping: boolean;
  error: string | null;
  setOpen: (open: boolean) => void;
  setProvider: (provider: AiProvider) => void;
  setModel: (model: string) => void;
  /** Drop the conversation if it belongs to a different user. */
  claim: (owner: string) => void;
  reset: () => void;
  send: (text: string, apiKey: string, onChanged: () => void) => Promise<void>;
  decide: (answer: 'approve' | 'reject', apiKey: string, onChanged: () => void) => Promise<void>;
  retry: (apiKey: string, onChanged: () => void) => Promise<void>;
  stop: () => void;
}

/** Incremented by reset(), so a response for a discarded conversation is dropped. */
let generation = 0;

const conversationDefaults = {
  messages: [] as ChatMessage[],
  pending: [] as PendingAction[],
  busy: false,
  stopping: false,
  error: null,
};

export const useAssistantStore = create<AssistantState>()(
  persist(
    (set, get) => {
      async function run(apiKey: string, onChanged: () => void, decisions?: Decisions) {
        const started = generation;
        const proposed = get().pending;
        set({ busy: true, stopping: false, error: null, pending: [] });

        for (let step = 0; step < MAX_STEPS; step++) {
          const { provider, models, messages } = get();
          let result;
          try {
            result = await aiApi.chat({ provider, model: models[provider], messages, decisions }, apiKey);
          } catch (error) {
            if (started !== generation) return;
            const status = (error as { response?: { status?: number } }).response?.status;
            const failure: Partial<AssistantState> = { busy: false, error: getErrorMessage(error) };
            if (decisions) {
              if (status && status < 500) {
                // rejected before anything ran: offer the same actions again
                failure.pending = proposed;
              } else {
                // may or may not have run: never send the approval a second time by itself
                failure.messages = [
                  ...messages,
                  ...Object.keys(decisions).map((id): ChatMessage => (
                    { role: 'tool', toolCallId: id, content: UNKNOWN_OUTCOME, isError: true }
                  )),
                ];
                onChanged();
              }
            }
            set(failure);
            return;
          }

          // data changed on the server even if this conversation was discarded meanwhile
          if (result.changed) onChanged();
          if (started !== generation) return;

          decisions = undefined;
          set((state) => ({ messages: [...state.messages, ...result.messages], pending: result.pending }));
          if (result.status !== 'continue' || get().stopping) break;
        }
        set({ busy: false, stopping: false });
      }

      return {
        open: false,
        provider: 'anthropic',
        models: DEFAULT_MODELS,
        owner: null,
        ...conversationDefaults,

        setOpen: (open) => set({ open }),
        setProvider: (provider) => set({ provider, error: null }),
        setModel: (model) => set((state) => ({ models: { ...state.models, [state.provider]: model } })),

        claim: (owner) => {
          if (get().owner === owner) return;
          generation++;
          set({ ...conversationDefaults, owner });
        },
        reset: () => {
          generation++;
          set(conversationDefaults);
        },

        send: async (text, apiKey, onChanged) => {
          const content = text.trim();
          if (!content || get().busy) return;
          // a new message abandons any change still waiting for approval
          set((state) => ({ messages: [...state.messages, { role: 'user', content }], pending: [] }));
          await run(apiKey, onChanged);
        },

        decide: async (answer, apiKey, onChanged) => {
          const { busy, pending } = get();
          if (busy || !pending.length) return;
          await run(apiKey, onChanged, Object.fromEntries(pending.map((p) => [p.id, answer])));
        },

        retry: async (apiKey, onChanged) => {
          if (get().busy) return;
          await run(apiKey, onChanged);
        },

        stop: () => {
          // The request in flight may be executing a change, so let it finish and stop after it.
          if (get().busy) set({ stopping: true });
        },
      };
    },
    {
      name: 'assistant-settings',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ provider: state.provider, models: state.models }),
    }
  )
);
