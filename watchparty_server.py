"""Run the Watch Party server: `python watchparty_server.py [--config PATH] [--host H] [--port N]`.

The code is the watchparty/ package; every other setting is in config.json, edited in /admin.
"""

from watchparty.app import main

if __name__ == "__main__":
    main()
