import { AsyncLocalStorage } from 'node:async_hooks'
import type { TransactionSql } from 'postgres'
import type { AppUser } from '../auth/currentUser'

// Only the server's verified Auth result enters this scope. Transaction-local
// settings prevent a pooled connection from transferring an exemption.
const operator = new AsyncLocalStorage<string>()

export function asCreator<T>(user: AppUser, action: () => Promise<T>): Promise<T> {
  return user.operator && !user.guest ? operator.run(user.id, action) : action()
}

export async function bindOperator(tx: TransactionSql, owner: string) {
  if (operator.getStore() === owner) await tx`select set_config('klipmatic.operator',${owner},true)`
}
