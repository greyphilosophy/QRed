import unittest

from verify_e2e_partitions import NODE_ID, matrix_entries, verify_coverage


class E2ECoverageGuardTests(unittest.TestCase):
    def test_disjoint_complete_assignment_passes(self):
        verify_coverage(['a', 'b', 'c'], {'one': ['a'], 'two': ['b', 'c']})

    def test_missing_test_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'missing'):
            verify_coverage(['a', 'b'], {'one': ['a']})

    def test_duplicate_test_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'duplicated'):
            verify_coverage(['a', 'b'], {'one': ['a'], 'two': ['a', 'b']})

    def test_unknown_test_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'unknown'):
            verify_coverage(['a'], {'one': ['a', 'extra']})

    def test_empty_shard_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'empty shards'):
            verify_coverage(['a'], {'one': ['a'], 'empty': []})

    def test_node_id_matcher_retains_parameter_spaces_and_nested_test_files(self):
        self.assertIsNotNone(NODE_ID.fullmatch(
            'tests/test_example.py::test_case[parameter with spaces]'))
        self.assertIsNotNone(NODE_ID.fullmatch(
            'tests/nested/test_example.py::TestExample::test_case[one two]'))

    def test_parser_rejects_missing_or_duplicate_entries(self):
        with self.assertRaises(ValueError):
            matrix_entries('name: CI\n', {})
        duplicate = '\n  e2e-tests:\n        shard: [photo-intensive, photo-intensive]\n    steps:\n'
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            matrix_entries(duplicate, {})

    def test_parser_uses_shared_args_and_rejects_workflow_drift(self):
        names = ['photo-intensive', 'photo-other', 'camera-capture',
                 'sealing-ocr-browser', 'exact-pdf-browser']
        selection = {'schema': 1, 'e2e': {name: ['tests', '-k', name] for name in names}}
        workflow = '\n  e2e-tests:\n        shard: [' + ', '.join(names) + ']\n    steps:\n'
        self.assertEqual(matrix_entries(workflow, selection), selection['e2e'])
        with self.assertRaisesRegex(ValueError, 'differ'):
            matrix_entries(workflow.replace('photo-other, ', ''), selection)


if __name__ == '__main__':
    unittest.main()
