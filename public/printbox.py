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
AGENT = 'VolcanoPrintBox/1'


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


def send_to_printer(address, data):
    """Sends raw printer bytes. Raises OSError when the printer cannot be reached."""
    with socket.create_connection((address, PORT), timeout=8) as s:
        s.settimeout(8)
        s.sendall(data)
        # Tell the printer we are done, then give it a moment to take everything in.
        try:
            s.shutdown(socket.SHUT_WR)
            s.settimeout(2)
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
            job = call(self.url + ('' if self.printer_ok else '?printer=down'))
        except (urllib.error.URLError, OSError, ValueError) as err:
            self.say(f'Cannot reach the website ({err}). Trying again.')
            return False

        self.name = NAMES.get(job.get('venue'), self.name)
        address = job.get('printer') or '192.168.1.6'
        if job.get('mode') != 'box':
            self.say('Printing through this phone is switched off in Admin, Settings. Waiting.')
            return False

        token = job.get('token')
        if not token:
            if time.time() - self.last_check > 60:
                self.last_check = time.time()
                self.printer_ok = printer_up(address)
            self.say('Waiting for orders.' if self.printer_ok else f'Cannot reach the printer at {address}. Is it on?')
            return False

        if token != self.last_printed:
            try:
                send_to_printer(address, base64.b64decode(job.get('data') or ''))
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
            log(f"{self.name + ': ' if self.name else ''}Printed {'receipt' if job.get('kind') == 'r' else 'kitchen ticket'} for order {job.get('number')}.")

        # Tell the website it printed. If this fails, the same token comes back and is not printed twice.
        try:
            call(self.url, {'token': token, 'ok': True, 'status': 'printed'})
        except (urllib.error.URLError, OSError, ValueError):
            pass
        return True


def main():
    setup = '--install' in sys.argv
    if setup:
        install()
    venues = [Venue(url) for url in read_urls()]
    lock = only_one(take_over=setup)  # noqa: F841 (kept open for as long as we run)
    if shutil.which('termux-wake-lock'):
        subprocess.call(['termux-wake-lock'])  # keeps Android from putting us to sleep
    log(f"Volcano print box started for {len(venues)} printer{'s' if len(venues) != 1 else ''}. Leave this app open.")

    while True:
        printed = False
        for venue in venues:
            printed = venue.step() or printed
        if not printed:
            time.sleep(3)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
