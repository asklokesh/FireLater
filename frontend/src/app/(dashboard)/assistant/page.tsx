'use client';

import { AssistantChat } from '@/components/assistant/AssistantChat';

export default function AssistantPage() {
  return (
    <div className="glass glass-panel mx-auto h-full w-full max-w-3xl rounded-3xl overflow-hidden">
      <AssistantChat />
    </div>
  );
}
