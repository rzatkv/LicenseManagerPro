"use client";
/**
 * Demo-only mock shell for the web terminal page. Loaded lazily from
 * views/Terminal.js behind the build-time demo literal, so none of
 * this ships in live bundles (same folding rule as utils/demoData.js).
 * No real commands ever run: a canned command set, the saved blocked
 * list honoured with the exact live refusal line, everything else a
 * bash-like "command not found".
 */

const PROMPT = "root@demo:~# ";
const BLOCKED_LINE = "Permission denied: you are not allowed to use this command.";

export function createDemoShell({write, clear, onExit, blocked}) {
    let line = "";
    let alive = true;
    const blockedSet = new Set((blocked || []).map(String));

    const run = (rawLine) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        const parts = trimmed.split(/\s+/);
        let cmd = parts[0];
        // `sudo rm ...` is judged by the command after sudo, like the
        // live server's blocked check.
        if (cmd === "sudo" && parts[1]) cmd = parts[1];
        const base = cmd.split("/").pop();
        if (blockedSet.has(base)) {
            write(`${BLOCKED_LINE}\r\n`);
            return;
        }
        const args = parts.slice(1);
        switch (base) {
            case "help":
                write("Available commands: help, whoami, hostname, id, pwd, ls, echo, date, uname, clear, exit\r\n");
                break;
            case "whoami":
                write("root\r\n");
                break;
            case "hostname":
                write("demo\r\n");
                break;
            case "id":
                write("uid=0(root) gid=0(root) groups=0(root)\r\n");
                break;
            case "pwd":
                write("/root\r\n");
                break;
            case "ls":
                write("Desktop  Documents  Downloads  license-manager-pro  notes.txt\r\n");
                break;
            case "echo":
                write(`${args.join(" ")}\r\n`);
                break;
            case "date":
                write(`${new Date().toString()}\r\n`);
                break;
            case "uname":
                write(args.includes("-a")
                    ? "Linux demo 6.8.0-demo x86_64 GNU/Linux\r\n"
                    : "Linux\r\n");
                break;
            case "clear":
                clear();
                break;
            case "exit":
            case "logout":
                write("logout\r\n");
                alive = false;
                onExit();
                break;
            default:
                write(`bash: ${base}: command not found\r\n`);
        }
    };

    return {
        start() {
            write("LicenseManagerPro demo terminal — this is a mock shell, no real commands run.\r\n");
            write("Type 'help' to see the available commands.\r\n");
            write(PROMPT);
        },
        input(data) {
            for (const ch of data) {
                if (!alive) return; // `exit` ended the session mid-paste
                if (ch === "\r" || ch === "\n") {
                    write("\r\n");
                    const submitted = line;
                    line = "";
                    run(submitted);
                    if (alive) write(PROMPT);
                } else if (ch === "\x7f" || ch === "\b") {
                    if (line.length > 0) {
                        line = line.slice(0, -1);
                        write("\b \b");
                    }
                } else if (ch === "\x03") { // Ctrl+C
                    line = "";
                    write(`^C\r\n${PROMPT}`);
                } else if (ch === "\x0c") { // Ctrl+L
                    clear();
                    write(PROMPT + line);
                } else if (ch >= " ") {
                    line += ch;
                    write(ch);
                }
            }
        },
    };
}
