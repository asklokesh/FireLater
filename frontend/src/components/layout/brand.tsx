export function FireLaterMark({ className = '' }: { className?: string }) {
  return (
    <svg className={className} width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <path d="M8 5h24l-4.7 7H3.3L8 5Z" fill="#7BECCD" />
      <path d="M8 15h18l-4.7 7h-18L8 15Z" fill="#A0F1DC" />
      <path d="M8 25h9l-4.7 7h-9L8 25Z" fill="#5BC8B6" />
    </svg>
  );
}
