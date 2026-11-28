// CI-only SMTP sink. Discards messages; never sends to the internet.
import { SMTPServer } from "smtp-server";
const server = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, _session, callback) {
    stream.on("data", () => {});
    stream.on("end", callback);
  },
});
server.listen(Number(process.env.SMTP_PORT || 1025), "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => server.close(() => process.exit(0)));
