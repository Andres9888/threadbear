// The done card's Tasks strip on sample rows with no backend
// (web/done-card-fixture.html), for checking its layout on a wide and a
// narrow window. A tick shows as it would while on its way. ?dark=1 for
// the dark look. Dev only.
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { doneTaskRows, type DoneTasks, type TaskTick } from './done-tasks';
import { DoneTasksStrip } from './done-tasks-view';
import './styles.css';

const next = ['Turn on import sorting in CI', 'Rename the helper file', 'Write the popup pages for the next release and check every one on a narrow phone screen'];
const strip: DoneTasks = {
  closes: [
    { taskId: 't5', number: 5, title: 'Relay keys', on: true },
    { taskId: 't9', number: 9, title: 'Make uploads resume after a crash, from the last good chunk, on every platform', on: false },
  ],
};

if (new URLSearchParams(location.search).get('dark') === '1') document.documentElement.dataset.theme = 'dark';

function Card() {
  const [pending, setPending] = useState<TaskTick>();
  const closes = doneTaskRows(strip, pending);
  return (
    <section className="card" style={{ margin: 16 }}>
      <h2>
        Done
        <button className="btn plain" style={{ marginLeft: 'auto' }}>
          Archive
        </button>
      </h2>
      <DoneTasksStrip closes={closes} busy={false} onClose={(c) => setPending({ key: c.key, on: !c.on })} />
      <div className="choices">
        <div className="loose-label">Or carry on</div>
        {next.map((row) => (
          <button key={row} className="choice">
            <span className="radio check" />
            <span>{row}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main className="thread" style={{ maxWidth: 760 }}>
      <Card />
    </main>
  </StrictMode>,
);
