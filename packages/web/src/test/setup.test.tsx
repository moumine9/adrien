import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';

/** Shows its text only after `ms`, as a lazily loaded page does on a slow CI runner. */
function Late({ ms }: { ms: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return shown ? <h1>Arrived</h1> : null;
}

test('a findBy query waits longer than Testing Library’s 1 s default for a page that arrives late', async () => {
  render(<Late ms={1_300} />);
  expect(await screen.findByRole('heading', { name: 'Arrived' })).toBeInTheDocument();
});
