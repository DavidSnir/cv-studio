.DEFAULT_GOAL := help

.PHONY: help on off up down start stop restart status backup test-launcher

help:
	@echo make on       - Start CV Preview and Telegram in the background
	@echo make off      - Stop the managed CV Studio processes
	@echo make restart  - Restart both processes
	@echo make status   - Show process status and log locations
	@echo make backup   - Copy personal data to a timestamped folder outside the repo

on up start:
	node scripts/studio.mjs on

off down stop:
	node scripts/studio.mjs off

restart:
	node scripts/studio.mjs restart

status:
	node scripts/studio.mjs status

backup:
	node --experimental-sqlite scripts/backup-data.mjs $(if $(DEST),--dest "$(DEST)")

test-launcher:
	node --test scripts/studio.test.mjs
