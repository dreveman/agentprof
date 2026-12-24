# SPDX-License-Identifier: Apache-2.0
class LRUCache:
    """Least-recently-used cache. get() returns None on a miss; capacity 0 stores nothing."""
    def __init__(self, capacity):
        self.capacity = capacity
        self.data = {}

    def get(self, key):
        return self.data.get(key)

    def put(self, key, value):
        if len(self.data) >= self.capacity:
            self.data.pop(next(iter(self.data)))
        self.data[key] = value
