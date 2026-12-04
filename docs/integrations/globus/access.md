# Globus — database access

> How to connect to the Globus Oracle database, what the client needs, and why.

---

## Connection

| What | Value |
|---|---|
| Host | `144.22.229.225` (public IP, SkyOne / Oracle Cloud) |
| Port | `1521`, TCP |
| Service name | `glb_pdb1.subnetpraxiorcu.vcnrootskyoneda.oraclevcn.com` (a service name, not a SID) |
| Database | Oracle Database 19c Standard Edition 2 |
| User | Read-only. Credentials in `apps/api/.env` (`GLOBUS_DB_*`) |
| Allowlist | By source public IP, managed by SkyOne. The office IP is allowed |
| Support | Praxio for Globus itself; SkyOne for the network and the database server |

TNS entry:

```
GLOBUS_PROD =
  (DESCRIPTION =
    (ADDRESS = (PROTOCOL = TCP)(HOST = 144.22.229.225)(PORT = 1521))
    (CONNECT_DATA =
      (SERVER = DEDICATED)
      (SERVICE_NAME = glb_pdb1.subnetpraxiorcu.vcnrootskyoneda.oraclevcn.com)
    )
  )
```

---

## Client requirements

Two server-side facts shape the client:

1. **Native Network Encryption is required.** The server refuses unencrypted sessions (it negotiates AES256 + SHA1). Thin drivers don't implement NNE: python-oracledb thin fails with `DPY-3001`, and node-oracledb thin fails the same way. They have to run in **thick mode**, on top of Oracle Instant Client. JDBC thin (SQL Developer, Java) supports NNE.
2. **The out-of-band check must be off.** See [the fix below](#ora-12637-on-19c-clients-fixed-2026-12-03). Without it, 19c+ clients hang for 60 s and fail with `ORA-12637`.

| Client | Setting |
|---|---|
| Instant Client / SQL*Plus / OCI (thick drivers) | `DISABLE_OOB_AUTO = TRUE` in `sqlnet.ora` |
| JDBC (SQL Developer, Java) | `-Doracle.net.disableOob=true` |
| Instant Client 18.x and older | Nothing: they don't run the check |

A server that runs the nyx API against Globus needs Instant Client installed and this `sqlnet.ora`.

---

## Running in the API

What a server running nyx's API needs to read Globus (the crew sync, [employee-sync.md](employee-sync.md)). Code: `apps/api/src/modules/integrations/globus/`.

| Need | How |
|---|---|
| Driver | `oracledb` (node-oracledb) in `apps/api`, **thick mode** (`GlobusDbService` calls `initOracleClient` on first use) |
| Oracle Instant Client | Basic (19.x or later) on the server. Ubuntu 24.04+: the `libaio.so.1` link above |
| Library path (Linux) | The Instant Client folder must be in the library path **before Node starts**: `libDir` is not enough on Linux (it fails with `DPI-1047 … libnnz19.so`). Register it once per machine: `echo <instantclient dir> \| sudo tee /etc/ld.so.conf.d/oracle-instantclient.conf && sudo ldconfig`, or set `LD_LIBRARY_PATH` in the API's service. Ubuntu 24.04+ with ldconfig: the `libaio.so.1` link inside the Instant Client folder is not enough (ldconfig registers libaio by its own name, `libaio.so.1t64`); add it where the loader always looks: `sudo ln -s libaio.so.1t64.0.2 /usr/lib/x86_64-linux-gnu/libaio.so.1` Off Linux: `GLOBUS_ORACLE_CLIENT_DIR` = the folder |
| `sqlnet.ora` | `DISABLE_OOB_AUTO = TRUE`, in the Instant Client's `network/admin/` |
| Credentials | `GLOBUS_DB_*` in `apps/api/.env` (see `.env.example`) |
| Network | The production server's IP is already in SkyOne's allowlist (2026-12-03) |
| Connections | One per read, opened on demand, 120 s call timeout. Reads only |

Without Instant Client only the calls into Globus fail ("Globus indisponível: …"); the rest of the API keeps running. Checked on the dev machine 2026-12-04: the full read of companies 7 and 9 takes ~1.5 s.

---

## Local tools

As set up on the dev machine (not in the repo):

| Tool | Where |
|---|---|
| Instant Client 19.29 (Basic + SQL*Plus) | `~/opt/oracle/instantclient_19_29`, with `sqlnet.ora` and `tnsnames.ora` in `network/admin/` |
| SQL*Plus, interactive | `~/opt/oracle/sqlplus-globus.sh` (reads `GLOBUS_DB_*` from `apps/api/.env`) |
| Query to CSV, from a script | `~/opt/oracle/globus-query.sh`: SQL on stdin, CSV on stdout |
| Oracle SQL Developer 24.3 | `~/opt/oracle/sqldeveloper`, running on a bundled JDK 21 (it fails on Java 25). Options in `~/.sqldeveloper/24.3.1/product.conf` |

Running a query:

```bash
echo "select codigolinha, nomelinha from globus45.bgm_cadlinhas where codigoempresa = 9 fetch first 5 rows only;" \
  | ~/opt/oracle/globus-query.sh
```

Tables are in schema `GLOBUS45`; start from [schema/](schema/README.md) and [queries/discovery.sql](queries/discovery.sql).

**On a new machine:** download Instant Client Basic + SQL*Plus (19.x or later) from Oracle, put `DISABLE_OOB_AUTO = TRUE` in its `network/admin/sqlnet.ora`, and recreate the two scripts above (they only export `LD_LIBRARY_PATH` / `TNS_ADMIN` and call `sqlplus` with the `.env` values).

Instant Client on Ubuntu 24.04+ needs a link `libaio.so.1 → /usr/lib/x86_64-linux-gnu/libaio.so.1t64` inside its folder.

### What the dev machine holds outside the repo

Everything set up for Globus on the dev machine, and how to undo it. Keep it current.

| What | Where | Undo |
|---|---|---|
| Instant Client 19.29, SQL*Plus, the two scripts | `~/opt/oracle/instantclient_19_29`, `~/opt/oracle/*.sh` | `rm -r` |
| SQL Developer and its JDK | `~/opt/oracle/sqldeveloper`, `jdk-21.0.13.1+2`, `~/.sqldeveloper`, `~/.local/share/applications/sqldeveloper.desktop` | `rm -r` / `rm` |
| Instant Client in the library path (root) | `/etc/ld.so.conf.d/oracle-instantclient.conf` | `sudo rm` it, then `sudo ldconfig` |
| `libaio.so.1` link (root) | `/usr/lib/x86_64-linux-gnu/libaio.so.1` | `sudo rm` it, then `sudo ldconfig`. Check first that no other package owns it: `dpkg -S /usr/lib/x86_64-linux-gnu/libaio.so.1` |
| Link made by `ldconfig` inside the Instant Client (root) | `~/opt/oracle/instantclient_19_29/libaio.so.1t64` | goes with the folder (`sudo rm` if the folder stays) |
| Connection traces sent to SkyOne | `~/Downloads/globus-trace-2026-12-02/` | `rm -r` once ticket 1126-004516 is closed |

No shell profile, environment variable or system service was changed. The API's `oracledb` package is a project dependency (`apps/api/package.json`), not a machine change.

---

## ORA-12637 on 19c+ clients (fixed 2026-12-03)

**Symptom:** the listener accepts the service, then the client sends the NNE negotiation and gets no answer; after 60 s the server resets the connection: `ORA-12637: Packet receive failed` (secondary `TNS-12532`), or `ORA-17002 Connection reset` in SQL Developer. It fails before the login.

**Cause:** right after the connect is accepted, 19c+ clients (NS protocol version 318) test out-of-band support by sending one byte as TCP urgent data (URG flag). Something on the path to the public IP drops or rewrites it, the two sides fall out of step, and the negotiation never gets its answer. Instant Client 18.5 (protocol 317) skips the test and connected at once. The IT team's machine also connected without changes; its client version wasn't checked. SkyOne's own test passed because it used the internal address `10.102.198.29`, which doesn't cross that path.

**Ruled out along the way:** service name, source IP, port, client version 19 vs 23, encryption algorithms (required AES256/SHA256 and rejected both behaved the same), EZConnect vs TNS, `SERVER = DEDICATED`.

The traces and the summary sent to SkyOne (ticket 1126-004516) are kept outside the repo in `~/Downloads/globus-trace-2026-12-02/`.
