interface SavedCredential {
  baseUrl: string
  key: CryptoKey
  iv: ArrayBuffer
  ciphertext: ArrayBuffer
}

const STORE = 'credentials'

async function accessStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) throw new Error('浏览器不支持保存凭证')
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('workspace-weflow', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

function readCredential(owner: string): Promise<SavedCredential | undefined> {
  return accessStore('readonly', (store) => store.get(owner))
}

function associatedData(owner: string, baseUrl: string) {
  return new TextEncoder().encode(JSON.stringify([owner, baseUrl]))
}

export async function readSavedWeFlowAddress(owner: string) {
  return (await readCredential(owner))?.baseUrl
}

export async function readSavedWeFlowToken(owner: string, baseUrl: string) {
  const item = await readCredential(owner)
  if (!item || item.baseUrl !== baseUrl) return undefined
  const buffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: item.iv, additionalData: associatedData(owner, baseUrl) }, item.key, item.ciphertext,
  )
  return new TextDecoder().decode(buffer)
}

export async function saveWeFlowCredential(owner: string, baseUrl: string, token: string) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12)).buffer
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: associatedData(owner, baseUrl) }, key, new TextEncoder().encode(token),
  )
  await accessStore('readwrite', (store) => store.put({ baseUrl, key, iv, ciphertext } satisfies SavedCredential, owner))
}

export async function forgetWeFlowCredential(owner: string) {
  await accessStore('readwrite', (store) => store.delete(owner))
}
