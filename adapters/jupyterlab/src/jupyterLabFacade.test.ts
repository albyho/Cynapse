import assert from 'node:assert/strict'
import Module from 'node:module'
import test from 'node:test'

import { applyJupyterLabAction } from './actions'
import type { JupyterLabNotebookFacade } from './jupyterLabFacade'

class KernelError extends Error {
  readonly errorName = 'NameError'
  readonly errorValue = 'fresh error'
  readonly traceback = ['fresh traceback']
}

class CodeCell {
  readonly model: {
    id: string
    executionCount: number
    outputs: { length: number }
  }
  readonly outputArea: { model: { toJSON: () => unknown[] } }

  constructor(id: string, hasOldOutput: boolean) {
    this.model = { id, executionCount: 7, outputs: { length: 0 } }
    // The previous run's error must not make a skipped cell look executed.
    this.outputArea = {
      model: {
        toJSON: () =>
          hasOldOutput
            ? [
                {
                  output_type: 'error',
                  ename: 'NameError',
                  evalue: 'old error',
                },
              ]
            : [],
      },
    }
  }
}

async function runCells(
  ids: string[],
  ranWithError: boolean,
  hasOldOutput = false,
) {
  const cells = ids.map((id) => new CodeCell(id, hasOldOutput))
  const notebook = { widgets: cells, async scrollToCell() {} }
  const calls: string[] = []
  type Listener = (
    sender: unknown,
    event: { notebook: typeof notebook; cell: CodeCell; error: KernelError },
  ) => void
  const listeners = new Set<Listener>()
  const NotebookActions = {
    executed: {
      connect: (listener: Listener) => listeners.add(listener),
      disconnect: (listener: Listener) => listeners.delete(listener),
    },
    async runCells(_: unknown, [cell]: CodeCell[]) {
      calls.push(cell.model.id)
      if (ranWithError) {
        for (const listener of listeners) {
          listener(null, { notebook, cell, error: new KernelError() })
        }
      }
      return false
    },
  }

  // JupyterLab's browser packages cannot load in the Node test runner.
  const original = Module.prototype.require
  let Facade: typeof JupyterLabNotebookFacade
  Module.prototype.require = function (id) {
    if (id === '@jupyterlab/notebook') return { NotebookActions, KernelError }
    if (id === '@jupyterlab/cells') return { CodeCell }
    if (id.startsWith('@jupyterlab/')) return {}
    return original.call(this, id)
  }
  try {
    Facade = require('./jupyterLabFacade').JupyterLabNotebookFacade
  } finally {
    Module.prototype.require = original
    delete require.cache[require.resolve('./jupyterLabFacade')]
  }
  const facade = Object.assign(Object.create(Facade.prototype), {
    app: { shell: { activateById() {} } },
    ensureNotebook: async () => ({ content: notebook }),
    ensureNotebookReady: async () => {},
    ensureKernel: async () => {},
    awaitKernelIdle: async () => {},
    saveNotebook: async () => {
      calls.push('save')
    },
  }) as JupyterLabNotebookFacade

  const ack = await applyJupyterLabAction(
    { type: 'JupyterLabCellRun', path: 'lesson.ipynb', timeout_ms: 500 },
    facade,
    new AbortController().signal,
  )
  assert.equal(listeners.size, 0)
  return { ack, calls }
}

for (const hasOldOutput of [false, true]) {
  test(`stops at a skipped cell with old output=${hasOldOutput}`, async () => {
    const { ack, calls } = await runCells(
      ['first', 'second'],
      false,
      hasOldOutput,
    )
    assert.deepEqual(calls, ['first'])
    assert.equal(ack.status, 'error')
    assert.equal(ack.code, 'cell_execution_failed')
    assert.match(ack.message ?? '', /first.*did not execute/)
  })
}

test('keeps a fresh exception from the last cell in the successful ACK', async () => {
  const { ack, calls } = await runCells(['last'], true)
  assert.deepEqual(calls, ['last', 'save'])
  assert.equal(ack.status, 'done')
  assert.equal(ack.error?.ename, 'NameError')
  assert.equal(ack.error?.evalue, 'fresh error')
})
