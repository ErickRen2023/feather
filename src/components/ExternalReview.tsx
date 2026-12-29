import { useMemo } from 'react'
import { tr } from '../i18n'
import type { Workbench } from '../workspace/workbench'
import { normalized } from '../workspace/text'
import { Modal } from './Dialogs'
import { Comparison } from './GitCompare'
import './git.css'

export default function ExternalReview({ wb, close }: { wb: Workbench; close: () => void }) {
  const b = wb.active
  const raw = b?.external?.kind === 'changed' ? b.external.raw : undefined
  const diff = useMemo(
    () => ({
      left: raw === undefined ? null : normalized(raw),
      right: b?.text ?? '',
      work: null,
      base: null,
      stages: [],
    }),
    [raw, b?.text],
  )
  return (
    <Modal
      title={tr('external.compare') + ' · ' + (b?.path ?? '')}
      variant="git external-review"
      close={close}
    >
      {b && raw !== undefined ? (
        <>
          <Comparison diff={diff} path={b.path} labels={[tr('external.disk'), tr('external.draft')]} />
          <footer>
            <button onClick={close}>{tr('action.cancel')}</button>
            <button
              className="error"
              onClick={() => {
                void wb.reloadDisk(b)
                close()
              }}
            >
              {tr('external.confirm')}
            </button>
            <button
              className="primary"
              onClick={() => {
                wb.keepLocal(b)
                close()
              }}
            >
              {tr('external.local')}
            </button>
          </footer>
        </>
      ) : (
        <div className="side-note">{tr('external.stale')}</div>
      )}
    </Modal>
  )
}
