# Deploying product mode on the EPFL VM (draft, untested)

Needs: Linux, Docker, outbound HTTPS, one inbound HTTPS port. Ask IT for a DNS name or use the VM's address.

1. Copy `.env.example` to `.env`; set `TESTER_PASSCODE`, `SESSION_PASSPHRASE`, `HOST_LABEL=epfl`, and `AI_*` once model access exists. Never commit `.env`.
2. Build and run (check the base image tag in the Dockerfile first):
   `docker build -t subzero-agent .` then
   `docker run -d --restart unless-stopped --env-file .env -p 127.0.0.1:8787:8787 -v subzero-data:/app/data subzero-agent`
3. Put HTTPS in front with a reverse proxy, for example Caddy: `your-host.example { reverse_proxy 127.0.0.1:8787 }`.
   Never expose port 8787 over plain HTTP: the form carries passwords.
4. Dry-run protocol on the VM: `docker exec -it <container> npx tsx src/cli.ts dryrun github --owner <name> --host epfl --n 5`
   (log in first with `session:capture` on a machine with a screen, then copy the encrypted session file in, or capture it over a remote display).
5. At the end of the experiment: `npx tsx src/cli.ts wipe`, delete the Docker volume, and delete `.env`.

Checks before testers use it: HTTPS works, wrong passcode is refused, the ad screen waits 15 s, and a run on your own throwaway account stops at the confirm step.
