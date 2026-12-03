#!/usr/bin/env python3
"""Volcano kitchen print box.

Runs on a phone (Termux on Android) or any small computer that stays in the kitchen.
It asks the website for the next ticket and sends it straight to the Star printer
over the restaurant's own network (port 9100). The printer itself no longer needs
the internet.

Setup (once):  echo 'https://.../api/printbox/<secret>' > ~/.printbox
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


def read_url():
    for arg in sys.argv[1:]:
        if arg.startswith('http'):
            return arg.strip()
    try:
        with open(CONFIG) as f:
            return f.read().strip()
    except OSError:
        sys.exit('No link found. Put the link from Admin, Settings in ' + CONFIG)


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


def only_one():
    """Keeps a second copy from starting (two copies would print every ticket twice)."""
    lock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        lock.bind(('127.0.0.1', 47631))
        lock.listen(1)
    except OSError:
        sys.exit(0)
    return lock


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


def main():
    if '--install' in sys.argv:
        install()
    url = read_url()
    lock = only_one()  # noqa: F841 (kept open for as long as we run)
    if shutil.which('termux-wake-lock'):
        subprocess.call(['termux-wake-lock'])  # keeps Android from putting us to sleep
    log('Volcano print box started. Leave this app open.')

    printer_ok = True
    last_check = 0.0
    last_printed = None
    said = None

    def say(text):
        nonlocal said
        if text != said:
            log(text)
            said = text

    while True:
        try:
            job = call(url + ('' if printer_ok else '?printer=down'))
        except (urllib.error.URLError, OSError, ValueError) as err:
            say(f'Cannot reach the website ({err}). Trying again.')
            time.sleep(5)
            continue

        address = job.get('printer') or '192.168.1.6'
        if job.get('mode') != 'box':
            say('Printing through this phone is switched off in Admin, Settings. Waiting.')
            time.sleep(15)
            continue

        token = job.get('token')
        if not token:
            if time.time() - last_check > 60:
                last_check = time.time()
                printer_ok = printer_up(address)
            say('Waiting for orders.' if printer_ok else f'Cannot reach the printer at {address}. Is it on?')
            time.sleep(3)
            continue

        if token != last_printed:
            try:
                send_to_printer(address, base64.b64decode(job.get('data') or ''))
            except OSError as err:
                printer_ok = False
                say(f'Cannot reach the printer at {address} ({err}). The ticket waits.')
                try:
                    call(url, {'ok': False, 'status': f'printer not reachable: {err}'[:100]})
                except (urllib.error.URLError, OSError, ValueError):
                    pass
                time.sleep(5)
                continue
            printer_ok = True
            last_printed = token
            said = None
            log(f"Printed {'receipt' if job.get('kind') == 'r' else 'kitchen ticket'} for order {job.get('number')}.")

        # Tell the website it printed. If this fails, the same token comes back and is not printed twice.
        try:
            call(url, {'token': token, 'ok': True, 'status': 'printed'})
        except (urllib.error.URLError, OSError, ValueError):
            time.sleep(3)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
