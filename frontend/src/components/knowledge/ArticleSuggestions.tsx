'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { richTextPreview } from '@/lib/rich-text';
import { knowledgeAssistApi, type SuggestedArticle, type SuggestionSource } from '@/lib/knowledge-assist';

const DEBOUNCE_MS = 300;

interface Props {
  title: string;
  description?: string;
  category?: string;
  source: SuggestionSource;
  onSolved: () => void;
}

/**
 * Likely answers while someone describes a problem. It only ever adds to the
 * form around it: a lookup that fails or hangs shows nothing and blocks nothing.
 */
export function ArticleSuggestions({ title, description = '', category, source, onSolved }: Props) {
  const [found, setFound] = useState<{ title: string; articles: SuggestedArticle[] }>({ title: '', articles: [] });
  const [solving, setSolving] = useState(false);
  const [error, setError] = useState('');
  const query = title.trim().slice(0, 500);
  const enough = query.split(/\s+/).filter(Boolean).length >= 3;
  const detail = description.trim().slice(0, 500);

  useEffect(() => {
    if (!enough) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      knowledgeAssistApi
        .suggest({ title: query, description: detail || undefined, category: category || undefined, source }, controller.signal)
        .then(articles => { if (!controller.signal.aborted) setFound({ title: query, articles }); })
        .catch(() => { if (!controller.signal.aborted) setFound({ title: query, articles: [] }); });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enough, query, detail, category, source]);

  if (!enough || !found.articles.length) return null;

  const solved = async (article: SuggestedArticle) => {
    setSolving(true);
    setError('');
    try {
      await knowledgeAssistApi.deflect(article.id, [query, detail].filter(Boolean).join(' — ').slice(0, 500), source);
      onSolved();
    } catch {
      setError('We could not record that. Please try again, or carry on with the form.');
      setSolving(false);
    }
  };

  return (
    <section aria-label="Suggested articles" className="rounded-xl border border-primary/30 bg-info-subtle p-4 space-y-3">
      <h2 className="text-sm font-semibold text-foreground">These articles may solve it</h2>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
      <ul className="space-y-2">
        {found.articles.map(article => (
          <li key={article.id} className="flex flex-col gap-2 rounded-lg bg-surface p-3 sm:flex-row sm:items-center">
            <BookOpen className="hidden h-5 w-5 flex-shrink-0 text-primary sm:block" />
            <div className="min-w-0 flex-1">
              {/* A new tab keeps what has been typed. */}
              <Link href={`/knowledge-base/${article.id}`} target="_blank" className="text-sm font-medium text-primary hover:underline">
                {article.title}
              </Link>
              {article.summary && <p className="mt-1 text-xs text-muted line-clamp-2">{richTextPreview(article.summary)}</p>}
            </div>
            <Button type="button" size="sm" variant="outline" disabled={solving} onClick={() => solved(article)}>
              This solved my problem
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
