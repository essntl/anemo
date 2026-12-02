"""How risky a shell command on a computer is: PowerShell and macOS rules on top of the
bash rules of policy/shell_risk.py (tools/builtin/computer.py's computer_shell uses them)."""

import re

from pydantic import BaseModel

from app.policy.models import Risk
from app.policy.shell_risk import classify, max_risk


def is_powershell(shell_kind: object) -> bool:
    """PowerShell (Windows PowerShell 5.1 or pwsh). Also what a device unknown to the step's
    list is taken to have, as before there were macOS clients."""
    return shell_kind not in ("zsh", "bash")


# -- computer_shell ----------------------------------------------------------------

# PowerShell on top of the bash rules of policy/shell_risk.py, which don't know cmdlets.
# Like those rules, they err upwards: they only decide when to ask first.
_PS_DANGEROUS: list[tuple[str, str]] = [
    (
        r"\b(remove-item|ri|rm|del|erase|rd|rmdir|clear-recyclebin|clear-content|clc|"
        r"remove-itemproperty|rp)\b",
        "deletes files or settings",
    ),
    (
        r"\b(format-volume|format(?![-\w])|clear-disk|initialize-disk|remove-partition|diskpart|"
        r"cipher\s+/w)\b",
        "formats or wipes a disk",
    ),
    (
        r"\b(new-localuser|set-localuser|remove-localuser|rename-localuser|enable-localuser|"
        r"disable-localuser|add-localgroupmember|remove-localgroupmember|net\s+user|"
        r"net\s+localgroup|net1)\b",
        "changes users",
    ),
    (r"\b(reg|reg\.exe)\s+(add|delete|import|load|unload|restore|copy)\b", "changes the registry"),
    (r"\bregedit\b", "changes the registry"),
    (r"\b(invoke-expression|iex)\b", "runs text as code (Invoke-Expression)"),
    # The call operator or dot-sourcing on anything but a plain name or path: a command
    # name built at run time (& ('Remove'+'-Item'), & (gcm i*x), . $x, & { ... }).
    (r"(^|[\s;|{(=])[&.]\s*([(\[{$]|\"[^\"]*\$)", "runs a command whose name is computed"),
    (r"(\.|::)delete\s*\(", "deletes with .Delete()"),
    (r"\bcmd(\.exe)?\b[^\n]*(\^|\"\")", "hides a cmd command with ^ or \"\""),
    (r"-(e|ec|enc|encodedcommand)\b", "runs an encoded command"),
    (r"\b(powershell|pwsh)(\.exe)?\b[^\n;]*\s-e[a-z]*\b", "runs an encoded command"),
    (r"-v[a-z]*[:\s]+['\"]?runas\b", "asks for administrator rights"),
    (
        r"\b(stop-computer|restart-computer|shutdown|bcdedit|set-executionpolicy|"
        r"set-mppreference|add-mppreference|takeown|icacls|vssadmin|wbadmin|set-acl)\b",
        "changes the system",
    ),
    (r"\bnetsh\s+(advfirewall|firewall|interface)\b", "changes the network or firewall"),
    (r"\b(set-netfirewallprofile|new-netfirewallrule|set-netfirewallrule|"
     r"disable-netfirewallrule|remove-netfirewallrule)\b", "changes the firewall"),
    (r"\b(enable-psremoting|wsman:)", "opens remote access"),
    (r"\b(register-scheduledtask|schtasks\s+/create|new-service|stop-service|"
     r"sc(\.exe)?\s+(create|config|delete|stop))\b", "changes services or scheduled tasks"),
    (r"\bset-service\b[^\n]*\b(disabled|stopped)\b", "changes services or scheduled tasks"),
    (r"\b(invoke-cimmethod|invoke-wmimethod)\b[^\n]*\bwin32_process\b|\[wmiclass\][^\n]*win32_process",
     "starts a process through WMI"),
    (r"\bcertutil\b[^\n]*-urlcache|\bbitsadmin\b[^\n]*/transfer|\bmshta\b|"
     r"\bmsiexec\b[^\n]*https?://", "downloads and runs a program"),
]  # fmt: skip
# The registry: a registry drive together with a cmdlet or alias that writes.
_PS_REGISTRY = re.compile(r"\bhk(lm|cu|cr|u|cc):|registry::|-psprovider\s+['\"]?registry")
_PS_WRITES = re.compile(
    r"\b(set|new|remove|rename|copy|move|clear)-item(property)?\b|"
    r"\b(sp|si|ni|rni|ren|cpi|cpp|copy|cp|mi|mp|move|mv|rp|ri|rm|del|erase|rd|rmdir|cli|clp)\b"
)
# Download, then run what came down.
_PS_DOWNLOAD = re.compile(
    r"-outfile\b|\bstart-bitstransfer\b|downloadfile\s*\(|\bcurl(\.exe)?\b[^;\n]*\s-o\s"
)
_PS_RUNS = re.compile(
    r"\b(start-process|saps|start|invoke-item|ii)\b|(^|[\s;&|])\.{1,2}[\\/]|"
    r"\b[\w-]+\.(exe|msi|bat|cmd|ps1|vbs|scr|com)\b"
)
_PS_NETWORK = re.compile(
    r"(?i)(\bhttps?://|\\\\[\w.-]+\\|(^|[\s'\"(=])//[\w.-]+/|net\.mail|net\.sockets|webrequest|"
    r"\b(invoke-webrequest|iwr|invoke-restmethod|irm|curl|wget|"
    r"start-bitstransfer|webclient|httpclient|send-mailmessage|test-connection|"
    r"test-netconnection|ping|ssh|scp|sftp|ftp|telnet|nslookup|resolve-dnsname|tracert|"
    r"invoke-command|enter-pssession|new-pssession|net\s+use|winget|choco|scoop|certutil|"
    r"bitsadmin|mshta|install-module|install-package|install-script|update-module|"
    r"find-module|npm|pnpm|yarn|pip|pip3|nuget|dotnet\s+(add|restore)|"
    r"git\s+(clone|pull|push|fetch))\b)"
)


def _downloads_then_runs(lowered: str) -> bool:
    found = _PS_DOWNLOAD.search(lowered)
    if found is None:
        return False
    rest = lowered[found.end() :]
    after = re.search(r"[;\n|]|&&", rest)
    return after is not None and bool(_PS_RUNS.search(rest[after.end() :]))


class PowerShellRisk(BaseModel):
    risk: Risk
    reasons: list[str]
    network: bool


def rate_powershell(command: str) -> PowerShellRisk:
    """How risky a PowerShell command is: the shell_risk rules, raised by the PowerShell
    rules (deleting, formatting, users, the registry: dangerous), and whether it uses the
    network."""
    base = classify(command)
    risk: Risk = base.risk
    reasons = list(base.reasons)
    lowered = command.lower()
    found = [reason for pattern, reason in _PS_DANGEROUS if re.search(pattern, lowered)]
    if _PS_REGISTRY.search(lowered) and _PS_WRITES.search(lowered):
        found.append("changes the registry")
    if _downloads_then_runs(lowered):
        found.append("downloads and runs a program")
    for reason in found:
        risk = max_risk(risk, "dangerous")
        if reason not in reasons:
            reasons.insert(0, reason)
    return PowerShellRisk(risk=risk, reasons=reasons, network=bool(_PS_NETWORK.search(command)))


# zsh and bash on a Mac: the rules run_shell uses (policy/shell_risk.py), raised to dangerous
# by these macOS commands, which those rules don't know. They err upwards, as the others.
_MAC_DANGEROUS: list[tuple[str, str]] = [
    (r"\bosascript\b", "runs AppleScript, which can control other apps"),
    (r"\bdefaults\s+(write|delete|import)\b", "changes app or system settings"),
    (r"\blaunchctl\b", "changes background services"),
    (r"\bdiskutil\s+(erase\w*|zerodisk|secureerase|partitiondisk|reformat|apfs\s+delete\w*)\b",
     "erases or repartitions a disk"),
    (r"\b(csrutil|spctl|tccutil|nvram|bless|kextload|kextunload|systemextensionsctl)\b",
     "changes the system's security"),
    (r"\bsecurity\s+(delete-\w+|dump-keychain|find-generic-password|find-internet-password|"
     r"add-\w+|import|set-\w+|unlock-keychain|authorizationdb)\b", "reads or changes the keychain"),
    (r"\b(dscl|sysadminctl|dseditgroup|createhomedir)\b", "changes users"),
    (r"\b(pmset|systemsetup|networksetup|scutil|fdesetup|softwareupdate)\b",
     "changes the system"),
    (r"\b(shutdown|reboot|halt)\b", "shuts the computer down"),
    (r"\bxattr\b[^\n;|]*\s-[a-z]*[dc]", "removes the quarantine or other file attributes"),
]  # fmt: skip
_POSIX_NETWORK = re.compile(
    r"(?i)(\bhttps?://|(^|[\s;|&(])(curl|wget|ssh|scp|sftp|ftp|telnet|nc|ncat|rsync|ping|"
    r"nslookup|dig|host|traceroute|brew|npm|pnpm|yarn|npx|pip|pip3|gem|cargo|mail|sendmail|"
    r"open\s+-a\s+mail|gh)\b|\bgit\s+(clone|pull|push|fetch)\b)"
)


class ShellRating(BaseModel):
    risk: Risk
    reasons: list[str]
    network: bool


def rate_posix(command: str) -> ShellRating:
    """How risky a zsh/bash command on a Mac is: the shell_risk rules, raised by the macOS
    rules, and whether it uses the network."""
    base = classify(command)
    risk: Risk = base.risk
    reasons = list(base.reasons)
    lowered = command.lower()
    for pattern, reason in _MAC_DANGEROUS:
        if re.search(pattern, lowered):
            risk = max_risk(risk, "dangerous")
            if reason not in reasons:
                reasons.insert(0, reason)
    return ShellRating(risk=risk, reasons=reasons, network=bool(_POSIX_NETWORK.search(command)))


def rate_command(command: str, shell_kind: object) -> ShellRating:
    """The rating by the device's shell: PowerShell rules, or zsh/bash (POSIX) rules."""
    if is_powershell(shell_kind):
        rated = rate_powershell(command)
        return ShellRating(risk=rated.risk, reasons=rated.reasons, network=rated.network)
    return rate_posix(command)
