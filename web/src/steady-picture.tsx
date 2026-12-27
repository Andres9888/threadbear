// A picture through the shared budget (budgeted-picture.tsx) that asks again
// a little later when it's refused: several can come at once and pass the
// budget together, and each lets go of its share within a moment.
import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';
import { BudgetedPicture } from './budgeted-picture';

const RETRY_MS = [500, 1500];

export function SteadyPicture({ onGiveUp, ...props }: ImgHTMLAttributes<HTMLImageElement> & { onGiveUp?: () => void }) {
  const [tries, setTries] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <BudgetedPicture
      key={tries}
      alt=""
      draggable={false}
      {...props}
      onError={onGiveUp}
      onRefused={() => {
        const wait = RETRY_MS[tries];
        if (wait === undefined) onGiveUp?.();
        else timer.current = setTimeout(() => setTries(tries + 1), wait);
      }}
    />
  );
}
