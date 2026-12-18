import React, { useState } from 'react';
import { Bot, CheckCircle2, MessageCircle, Send, Sparkles, X } from 'lucide-react';
import { apiFetch } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../api/client';

interface ProposedAction {
  type: 'STIR' | 'WATER_SPRAY' | 'DRY_LEAF_DOSE' | 'NEEM_MIST';
  unitId: string;
  slotNumber: number;
  durationSec: number;
  amount?: number;
  label: string;
  endpoint: string;
  requiresConfirmation: boolean;
}

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  label?: 'AI-generated';
  mode?: 'gemini' | 'fallback';
  fallbackReason?: string;
  proposedAction?: ProposedAction | null;
  actionResult?: string;
  citations?: Array<{ id: string; title: string }>;
}

const QUICK_PROMPTS: Record<UserRole, string[]> = {
  resident: ['How much waste has our society processed?', 'How does the intake shutter separate metal?'],
  operator: ['Show active alerts on this unit', 'Stir slot 3', 'Why is harvest drawer locked?'],
  society_admin: ['Summarize slot status & alerts', 'How do I provision a device key?', 'Stir slot 3'],
  buyer: ['What verified compost lots are available?', 'How do I check my orders?'],
  platform_admin: ['Summarize open alerts across units', 'How does Local Hardware Mode work?'],
};

export function ChatWidget() {
  const { user, activeUnitId } = useAuth();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      label: 'AI-generated',
      text: `Hi ${user?.name ?? ''}! Ask me about live CompostIQ data or the guidebook. Actions always require your confirmation.`,
    },
  ]);

  if (!user) return null;

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setInput('');
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, sender: 'user', text: trimmed };
    setMessages((prev) => [...prev, userMsg]);
    setBusy(true);

    try {
      const res = await apiFetch<{
        reply: string;
        label: 'AI-generated';
        mode: 'gemini' | 'fallback';
        fallbackReason?: string;
        proposedAction?: ProposedAction | null;
        citations?: Array<{ id: string; title: string }>;
      }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message: trimmed, unitId: activeUnitId }),
      });

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: res.reply,
          label: res.label,
          mode: res.mode,
          fallbackReason: res.fallbackReason,
          proposedAction: res.proposedAction,
          citations: res.citations,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          label: 'AI-generated',
          text: err instanceof Error ? err.message : 'Unable to reach assistant.',
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function confirmProposedAction(msgId: string, action: ProposedAction) {
    setBusy(true);
    try {
      const res = await apiFetch<{ reason?: string; status?: string }>(action.endpoint, {
        method: 'POST',
        body: JSON.stringify({
          slotNumber: action.slotNumber,
          type: action.type,
          durationSec: action.durationSec,
          amount: action.amount,
        }),
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, proposedAction: null, actionResult: `Confirmed (${res.status ?? 'OK'}): ${res.reason ?? action.label}` }
            : m
        )
      );
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionResult: `Blocked: ${err instanceof Error ? err.message : 'Action rejected'}` }
            : m
        )
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed bottom-16 md:bottom-5 right-4 z-40">
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          data-testid="chat-bubble-btn"
          className="flex items-center gap-2 rounded-full bg-[#1F3D2F] px-4 py-3 text-xs font-bold text-[#EFEBDD] shadow-lg hover:opacity-95 cursor-pointer"
        >
          <MessageCircle className="h-4 w-4" />
          <span>CompostIQ AI</span>
        </button>
      ) : (
        <div
          data-testid="chat-panel"
          className="w-[340px] sm:w-[390px] max-h-[520px] flex flex-col rounded-2xl border border-[#8FA68C] bg-[#EFEBDD] shadow-2xl overflow-hidden"
        >
          <div className="flex items-center justify-between bg-[#1F3D2F] px-4 py-3 text-[#EFEBDD]">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4" />
              <div>
                <div className="font-display text-sm font-bold">CompostIQ Assistant</div>
                <div className="text-[10px] text-[#A9BBA3]">Role: {user.role} · AI-generated</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-1 hover:bg-white/10"
              aria-label="Close chat"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-xl p-2.5 space-y-1.5 ${
                  m.sender === 'user'
                    ? 'ml-8 bg-[#1F3D2F] text-[#EFEBDD]'
                    : 'mr-4 border border-[#8FA68C] bg-[#A9BBA3]/20 text-[#1F3D2F]'
                }`}
              >
                {m.sender === 'assistant' && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                    <span className="inline-flex items-center gap-1 rounded bg-[#1F3D2F] px-1.5 py-0.5 text-[#EFEBDD]">
                      <Sparkles className="h-2.5 w-2.5" /> {m.label ?? 'AI-generated'}
                    </span>
                    {m.mode === 'fallback' && (
                      <span className="rounded border border-[#B07A3E] bg-[#B07A3E]/15 px-1.5 py-0.5 text-[#5A4632]">
                        Rule-based fallback
                      </span>
                    )}
                  </div>
                )}

                <div className="whitespace-pre-wrap leading-relaxed">{m.text}</div>

                {m.proposedAction && (
                  <div className="rounded-lg border border-[#1F3D2F] bg-[#EFEBDD] p-2 space-y-1.5">
                    <div className="font-bold text-[#1F3D2F]">Confirm Proposed Action:</div>
                    <div className="text-[11px] text-[#5A4632]">{m.proposedAction.label}</div>
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="chat-confirm-action-btn"
                      onClick={() => confirmProposedAction(m.id, m.proposedAction!)}
                      className="btn-forest w-full flex items-center justify-center gap-1 py-1.5 text-[11px]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Confirm &amp; Execute
                    </button>
                  </div>
                )}

                {m.actionResult && (
                  <div className="rounded bg-[#1F3D2F]/10 px-2 py-1 text-[11px] font-semibold text-[#1F3D2F]">
                    {m.actionResult}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="border-t border-[#8FA68C] px-3 py-1.5 flex flex-wrap gap-1 bg-[#A9BBA3]/15">
            {(QUICK_PROMPTS[user.role] ?? []).map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => sendMessage(q)}
                className="rounded-full border border-[#8FA68C] bg-[#EFEBDD] px-2 py-0.5 text-[10px] font-semibold text-[#1F3D2F] hover:bg-[#A9BBA3]/40"
              >
                {q}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
            className="flex items-center gap-1.5 border-t border-[#8FA68C] p-2 bg-[#EFEBDD]"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask CompostIQ assistant..."
              className="flex-1 rounded-lg border border-[#8FA68C] bg-white/70 px-2.5 py-1.5 text-xs text-[#1F3D2F] focus:outline-none"
            />
            <button type="submit" disabled={busy || !input.trim()} className="btn-forest p-2">
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
