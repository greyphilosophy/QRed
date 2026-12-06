.PHONY: install install-frontend run tests demo build clean lint doctor check-fast check-full test-ocr test-scanner reproduce test-inventory test list-tests benchmark check-docs

# Frontend (previous entry points preserved)
install install-frontend:
	cd frontend && npm ci

build:
	cd frontend && npm ci && npm run build

lint:
	cd frontend && npm run lint

run:
	cd frontend && npm start

tests:
	cd frontend && npm test

# Development checks use shared selections with CI.
check-docs:
	node --test tools/ci/test_documentation.test.mjs

test-inventory:
	node --test tools/ci/test_inventory.test.mjs

doctor:
	node tools/qred-dev.mjs doctor

check-fast:
	node tools/qred-dev.mjs fast

check-full:
	node tools/qred-dev.mjs full

test-ocr:
	node tools/qred-dev.mjs ocr

test-scanner:
	node tools/qred-dev.mjs scanner

# Feature/level/resource filters combine with AND; no standalone checks run.
test:
	node tools/qred-dev.mjs select --feature "$(FEATURE)" --level "$(LEVEL)" --resource "$(RESOURCE)"

list-tests:
	node tools/qred-dev.mjs list --feature "$(FEATURE)" --level "$(LEVEL)" --resource "$(RESOURCE)"

# Serial, opt-in measurement; no additional benchmark execution in normal CI.
benchmark:
	node tools/optical-benchmarks.mjs "$(BENCHMARK)"

# Example: make reproduce CASE=black-banner
reproduce:
	node tools/regression-lab.mjs "$(CASE)"

clean:
	find . -type d -name '__pycache__' -exec rm -rf {} +
	find . -type f -name '*.pyc' -delete
	rm -rf .pytest_cache frontend/node_modules frontend/build frontend/dist

demo:
	@echo "QRed is fully client-side — no backend server needed."
	@echo "Running the dev server..."
	cd frontend && npm start
