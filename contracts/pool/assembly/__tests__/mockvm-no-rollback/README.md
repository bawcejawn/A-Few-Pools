# Audit tests parked here (not run by `npm test`)

These audit impersonation/insider tests fail **identically on the v1 and v2 contracts** with the repo's
`@koinos/mock-vm` 1.3.0: after a call is correctly refused (the `toThrow` part passes), mock-vm does not roll
back the refused call's writes, so the state checks that follow read broken data ("Unexpected 'null'").
The audit report records the same artifact for the insider cases. Their refusals are covered by the specs that
do run (pool.spec.ts, the fuzz seeds, rt-imp-addfrom) and must be re-checked on Harbinger and in the follow-up audit.
