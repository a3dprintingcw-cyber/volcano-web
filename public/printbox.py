#!/usr/bin/env python3
"""Volcano kitchen print box.

Runs on a phone (Termux on Android) or any small computer that stays in the kitchen.
It asks the website for the next ticket and sends it straight to the printer over
the restaurant's own network (port 9100): the Star downstairs, the Epson on the
rooftop, or both. The printers themselves no longer need the internet.

Setup (once):  echo 'https://.../api/printbox/<secret>' >> ~/.printbox   (one line per printer)
               python ~/printbox.py --install
The link comes from Admin, Settings, Kitchen printer. Keep it private.
"""
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

HOME = os.path.expanduser('~')
CONFIG = os.path.join(HOME, '.printbox')
PORT = 9100
AGENT = 'VolcanoPrintBox/3'
UPDATE_EVERY = 30 * 60  # seconds between checks for a newer copy of this program on the website


def log(text):
    print(time.strftime('%H:%M:%S'), text, flush=True)


def read_urls():
    """One link per venue. A phone can print for Street Food, for Experience, or for both."""
    urls = [a.strip() for a in sys.argv[1:] if a.startswith('http')]
    if not urls:
        try:
            with open(CONFIG) as f:
                urls = [line.strip() for line in f if line.strip().startswith('http')]
        except OSError:
            pass
    urls = list(dict.fromkeys(urls))  # the same link twice counts once
    if not urls:
        sys.exit('No link found. Put the link from Admin, Settings in ' + CONFIG)
    return urls


def call(url, body=None, timeout=20):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={'User-Agent': AGENT, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read().decode() or '{}')


def connect(address, tries=4):
    """The printer takes one connection at a time and says no while it is still busy with the
    last ticket, so a refusal is tried again a few times before it counts as not reachable."""
    for attempt in range(tries):
        try:
            return socket.create_connection((address, PORT), timeout=8)
        except OSError:
            if attempt == tries - 1:
                raise
            time.sleep(2)


class PartlySent(OSError):
    """The printer took the connection and at least part of the ticket, then stopped answering.
    It may well have printed it already."""


def send_to_printer(address, data):
    """Sends raw printer bytes. Raises OSError when the printer cannot be reached (nothing was sent),
    or PartlySent when the connection broke while sending (the printer may have printed it)."""
    with connect(address) as s:
        # A receipt with the logo is big and the Star takes it slowly: give it a full minute.
        s.settimeout(60)
        try:
            s.sendall(data)
        except OSError as err:
            raise PartlySent(str(err) or 'timed out') from err
        # Tell the printer we are done, then give it a moment to take everything in.
        try:
            s.shutdown(socket.SHUT_WR)
            s.settimeout(4)
            while s.recv(1024):
                pass
        except OSError:
            pass


def printer_up(address):
    try:
        with socket.create_connection((address, PORT), timeout=5):
            return True
    except OSError:
        return False


PIDFILE = os.path.join(HOME, '.printbox.pid')
IDFILE = os.path.join(HOME, '.printbox.id')


def box_id():
    """A name for this phone, made once. The website hands each ticket to one phone at a time,
    so two phones set up for the same printer do not both print it."""
    try:
        value = open(IDFILE).read().strip()
        if value:
            return value
    except OSError:
        pass
    value = os.urandom(6).hex()
    try:
        with open(IDFILE, 'w') as f:
            f.write(value)
    except OSError:
        pass
    return value


def only_one(take_over=False):
    """Keeps a second copy from starting (two copies would print every ticket twice).
    With take_over (setup was run again) the copy that is already running is stopped first."""
    for attempt in range(2):
        lock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            lock.bind(('127.0.0.1', 47631))
            lock.listen(1)
            with open(PIDFILE, 'w') as f:
                f.write(str(os.getpid()))
            return lock
        except OSError:
            lock.close()
            if not take_over or attempt:
                sys.exit(0)
            try:
                os.kill(int(open(PIDFILE).read().strip()), 15)
            except (OSError, ValueError):
                pass
            if shutil.which('pkill'):
                # Older copies wrote no pid file. This process and the one that started it are left alone.
                out = subprocess.run(['pgrep', '-f', 'printbox.py'], capture_output=True, text=True).stdout.split()
                for pid in out:
                    if pid.isdigit() and int(pid) not in (os.getpid(), os.getppid()):
                        try:
                            os.kill(int(pid), 15)
                        except OSError:
                            pass
            time.sleep(2)
    sys.exit(0)


def install():
    """Starts the print box whenever Termux opens, and at boot if Termux:Boot is installed."""
    me = os.path.abspath(__file__)
    line = f'(python {me} >> ~/printbox.log 2>&1 &)  # volcano print box'
    rc = os.path.join(HOME, '.bashrc')
    try:
        current = open(rc).read()
    except OSError:
        current = ''
    if 'volcano print box' not in current:
        with open(rc, 'a') as f:
            f.write('\n' + line + '\n')
    boot = os.path.join(HOME, '.termux', 'boot')
    os.makedirs(boot, exist_ok=True)
    script = os.path.join(boot, 'printbox')
    with open(script, 'w') as f:
        f.write('#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\n' + f'python {me} >> ~/printbox.log 2>&1 &\n')
    os.chmod(script, 0o755)
    log('Installed. The print box now starts whenever Termux opens.')


NAMES = {'street': 'Street Food', 'rooftop': 'Experience'}


class Venue:
    """One link: its printer state and what was last said about it."""

    def __init__(self, url):
        self.url = url
        self.box = box_id()
        self.name = ''
        self.printer_ok = True
        self.last_check = 0.0
        self.last_printed = None
        self.said = None

    def say(self, text):
        if text != self.said:
            log((self.name + ': ' if self.name else '') + text)
            self.said = text

    def step(self):
        """Asks for one ticket and prints it. Returns True when something was printed."""
        try:
            job = call(f"{self.url}?box={self.box}" + ('' if self.printer_ok else '&printer=down'))
        except (urllib.error.URLError, OSError, ValueError) as err:
            self.say(f'Cannot reach the website ({err}). Trying again.')
            return False

        self.name = NAMES.get(job.get('venue'), self.name)
        address = job.get('printer') or '192.168.1.6'
        if job.get('mode') != 'box':
            self.say('Printing through this phone is switched off in Admin, Settings. Waiting.')
            return False

        token = job.get('token')
        if job.get('busy'):
            self.say('Another phone is printing for this printer too. Only one phone should: remove the link from the other one.')
            return False
        if not token:
            if time.time() - self.last_check > 60:
                self.last_check = time.time()
                self.printer_ok = printer_up(address)
            self.say('Waiting for orders.' if self.printer_ok else f'Cannot reach the printer at {address}. Is it on?')
            return False

        receipt = job.get('kind') == 'r'
        slow = False
        if token != self.last_printed:
            try:
                send_to_printer(address, base64.b64decode(job.get('data') or ''))
            except PartlySent as err:
                if not receipt:
                    # A kitchen ticket must come out, even if that means it comes out twice.
                    self.printer_ok = False
                    self.say(f'The printer stopped halfway through the kitchen ticket for order {job.get("number")} ({err}). Sending it again.')
                    return False
                # The printer most likely printed the receipt already. Sending it again is what
                # printed receipts twice, so it counts as printed. Staff can use Print again.
                slow = True
                log(f"{self.name + ': ' if self.name else ''}The printer was slow with the receipt for order "
                    f"{job.get('number')} ({err}). Not sending it again. If it did not come out, use Print again.")
            except OSError as err:
                self.printer_ok = False
                self.say(f'Cannot reach the printer at {address} ({err}). The ticket waits.')
                try:
                    call(self.url, {'ok': False, 'status': f'printer not reachable: {err}'[:100]})
                except (urllib.error.URLError, OSError, ValueError):
                    pass
                return False
            self.printer_ok = True
            self.last_printed = token
            self.said = None
            placed = f" (ordered {job['placed']})" if job.get('placed') else ''
            if not slow:
                log(f"{self.name + ': ' if self.name else ''}Printed {'receipt' if receipt else 'kitchen ticket'} for order {job.get('number')}{placed}.")

        # Tell the website it printed. If this fails, the same token comes back and is not printed twice.
        try:
            call(self.url, {'token': token, 'ok': True, 'status': 'printed'})
        except (urllib.error.URLError, OSError, ValueError):
            pass
        return True


def update_self(urls):
    """Fetches this program from the website again. When it has changed, the new copy takes over,
    so a fix reaches the kitchen phone without anyone typing on it."""
    me = os.path.abspath(__file__)
    try:
        site = urls[0].split('/api/')[0]
        req = urllib.request.Request(site + '/printbox.py', headers={'User-Agent': AGENT})
        with urllib.request.urlopen(req, timeout=20) as res:
            new = res.read()
        if b'Volcano kitchen print box' not in new or new == open(me, 'rb').read():
            return
        compile(new, 'printbox.py', 'exec')  # never swap in a broken copy
        with open(me + '.new', 'wb') as f:
            f.write(new)
        os.replace(me + '.new', me)
    except (urllib.error.URLError, OSError, ValueError, SyntaxError):
        return
    log('A newer version was downloaded. Restarting.')
    os.execv(sys.executable, [sys.executable, me] + [a for a in sys.argv[1:] if a != '--install'])


def main():
    setup = '--install' in sys.argv
    if setup:
        install()
    venues = [Venue(url) for url in read_urls()]
    lock = only_one(take_over=setup)  # noqa: F841 (kept open for as long as we run)
    if shutil.which('termux-wake-lock'):
        subprocess.call(['termux-wake-lock'])  # keeps Android from putting us to sleep
    log(f"Volcano print box started for {len(venues)} printer{'s' if len(venues) != 1 else ''}. Leave this app open.")

    last_round = time.time()
    last_update = time.time()
    while True:
        # A round takes a few seconds. A much longer gap means Android stopped this app for a while
        # (battery saving), and no ticket could print in that time. Saying so makes it easy to spot.
        gap = time.time() - last_round
        if gap > 90:
            log(f'This app was paused by the phone for {int(gap // 60)} min {int(gap % 60)} s. Tickets waited. '
                'Check: Settings, Apps, Termux, Battery, Unrestricted.')
            for venue in venues:
                venue.said = None
        last_round = time.time()
        printed = False
        for venue in venues:
            printed = venue.step() or printed
        if not printed:
            if time.time() - last_update > UPDATE_EVERY:
                last_update = time.time()
                update_self([v.url for v in venues])  # on a restart the lock is released by itself
            time.sleep(3)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
