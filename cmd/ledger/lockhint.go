package main

// instanceLockDocs is the operations guide's section on host commands and the
// instance lock. A refused host command points there, containers included.
const instanceLockDocs = "https://aurimasniekis.github.io/go-ledger/operators/operations#host-commands-and-the-instance-lock"

// stopItFirst is appended to the error of a host command that finds the
// database held by a running "ledger serve" (store.ErrInstanceLocked).
const stopItFirst = "; stop it first (see " + instanceLockDocs + ")"
