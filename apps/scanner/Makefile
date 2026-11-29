# make test: unit tests on the host, then the image and its integration tests in Docker.
.PHONY: test unit image
unit:
	python3 -m unittest discover -s tests -p 'test_unit.py' -v
image:
	docker build -t scanner:local .
test:
	bash scripts/test.sh
