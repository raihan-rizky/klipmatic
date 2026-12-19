export interface RecoveryScope { ownerId: string; projectId: string; revisionId: string }
export interface RecoveryRecord extends RecoveryScope { id: string; updatedAt: number }
type Store = 'drafts' | 'exports' | 'timeline-exports'
const stores: Store[] = ['drafts', 'exports', 'timeline-exports']
let opening: Promise<IDBDatabase> | undefined

const scopeKey = ({ ownerId, projectId, revisionId }: RecoveryScope) => [ownerId, projectId, revisionId]
const itemKey = (scope: RecoveryScope, id: string) => [...scopeKey(scope), id]

function database(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('klipmatic-editor-recovery', 2)
    request.onupgradeneeded = () => {
      for (const name of stores) {
        if (request.result.objectStoreNames.contains(name)) continue
        const store = request.result.createObjectStore(name, { keyPath: ['ownerId', 'projectId', 'revisionId', 'id'] })
        store.createIndex('scope', ['ownerId', 'projectId', 'revisionId'])
      }
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); opening = undefined }
      resolve(request.result)
    }
  }).catch(error => { opening = undefined; throw error })
  return opening
}

async function readWrite<T>(store: Store, mode: IDBTransactionMode, callback: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(store, mode)
    const request = callback(transaction.objectStore(store))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error('Editor recovery storage was interrupted.'))
  })
}

export async function listRecovery<T extends RecoveryRecord>(store: Store, scope: RecoveryScope): Promise<T[]> {
  return readWrite(store, 'readonly', objectStore => objectStore.index('scope').getAll(scopeKey(scope)))
}

export function getRecovery<T extends RecoveryRecord>(store: Store, scope: RecoveryScope, id: string): Promise<T | undefined> {
  return readWrite(store, 'readonly', objectStore => objectStore.get(itemKey(scope, id)))
}

export function putRecovery(store: Store, value: RecoveryRecord): Promise<IDBValidKey> {
  return readWrite(store, 'readwrite', objectStore => objectStore.put(value))
}

export function deleteRecovery(store: Store, scope: RecoveryScope, id: string): Promise<undefined> {
  return readWrite(store, 'readwrite', objectStore => objectStore.delete(itemKey(scope, id)))
}

const draftLockName = (scope: RecoveryScope, id: string) => 'klipmatic-draft:' + itemKey(scope, id).join(':')

export async function abandonedDrafts<T extends RecoveryRecord>(scope: RecoveryScope): Promise<T[]> {
  if (!navigator.locks) throw new Error('This browser cannot coordinate edit recovery between tabs.')
  const [rows, locks] = await Promise.all([listRecovery<T>('drafts', scope), navigator.locks.query()])
  const held = new Set(locks.held?.map(lock => lock.name))
  return rows.filter(row => !held.has(draftLockName(scope, row.id)))
}

export function lockRecovery(scope: RecoveryScope, id: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    if (!navigator.locks) {
      reject(new Error('This browser cannot coordinate edit recovery between tabs.'))
      return
    }
    void navigator.locks.request(draftLockName(scope, id), { ifAvailable: true }, async lock => {
      if (!lock) { resolve(null); return }
      await new Promise<void>(release => resolve(release))
    }).catch(reject)
  })
}
