import { redirect } from 'next/navigation';

// Service requests are raised from a catalog item; "New Request" lands there.
export default function NewRequestPage() {
  redirect('/catalog');
}
