# make unit: the pure unit tests on the host (no Docker).
# make test: unit tests, then the image and its integration tests in Docker.
# make measure: image size, memory and timings with the real image.
.PHONY: test unit image measure
unit:
	python3 -m unittest discover -s tests -p 'test_unit.py' -v
	python3 -m unittest discover -s tests -p 'test_walker.py' -v
image:
	docker build --build-arg "DB_STAMP=$$(date -u +%F)" -t scanner:local .
test:
	bash scripts/test.sh
measure:
	bash scripts/measure.sh
