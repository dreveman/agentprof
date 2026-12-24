# SPDX-License-Identifier: Apache-2.0
import unittest
from lru import LRUCache

class LRUTest(unittest.TestCase):
    def test_get_refreshes(self):
        c = LRUCache(2); c.put('a', 1); c.put('b', 2); c.get('a'); c.put('c', 3)
        self.assertEqual((c.get('a'), c.get('b'), c.get('c')), (1, None, 3))
    def test_update_does_not_evict(self):
        c = LRUCache(2); c.put('a', 1); c.put('b', 2); c.put('b', 5)
        self.assertEqual((c.get('a'), c.get('b')), (1, 5))
    def test_zero_capacity(self):
        c = LRUCache(0); c.put('a', 1); self.assertIsNone(c.get('a'))

if __name__ == '__main__':
    unittest.main()
