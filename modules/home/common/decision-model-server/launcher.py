#!/usr/bin/env python3
"""Launch the configured decision model server implementation."""

# D3 is currently the only implementation. A replacement must implement the
# documented HTTP contract; this entry point does not select arbitrary models.
from d3_adapter import main


if __name__ == "__main__":
    raise SystemExit(main())
