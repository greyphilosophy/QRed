import unittest
from unittest.mock import patch

from repository_checks import select_files, run_file

from verify_e2e_partitions import NODE_ID, matrix_entries, verify_coverage, verify_inventory_collection, verify_poppler_setup


class E2ECoverageGuardTests(unittest.TestCase):
    def test_repository_python_selection_and_empty_collection(self):
        known = ['tools/ci/test_verify_e2e_partitions.py']
        self.assertEqual(select_files(known, []), known)
        self.assertEqual(select_files(known, known), known)
        for requested in [['unknown.py'], known + known]:
            with self.assertRaisesRegex(ValueError, 'Invalid repository Python test selection'):
                select_files(known, requested)
        with patch('repository_checks.unittest.TestLoader') as loader:
            loader.return_value.discover.return_value.countTestCases.return_value = 0
            with self.assertRaisesRegex(ValueError, 'No unittest cases collected'):
                run_file(known[0])

    def test_inventory_matches_collected_files(self):
        verify_inventory_collection(
            ['tests/test_one.py::test_a', 'tests/test_one.py::test_b[param]', 'tests/test_two.py::test_c'],
            ['tests/test_one.py', 'tests/test_two.py'])
        with self.assertRaisesRegex(ValueError, 'missing=tests/test_two.py'):
            verify_inventory_collection(['tests/test_one.py::test_a'], ['tests/test_one.py', 'tests/test_two.py'])
        with self.assertRaisesRegex(ValueError, 'unknown=tests/test_other.py'):
            verify_inventory_collection(['tests/test_one.py::test_a', 'tests/test_other.py::test_b'], ['tests/test_one.py'])
        with self.assertRaisesRegex(ValueError, 'duplicated'):
            verify_inventory_collection(['tests/test_one.py::test_a'], ['tests/test_one.py', 'tests/test_one.py'])

    def test_only_shards_without_poppler_can_bypass_installation(self):
        workflow = 'case "$SHARD" in\n  photo|camera) exit 0 ;;\nesac'
        files = {'photo.py': {'resources': []}, 'print.py': {'resources': ['poppler']}}
        shards = {'photo': ['photo.py::a'], 'camera': ['photo.py::b'], 'mixed': ['photo.py::c', 'print.py::d']}
        verify_poppler_setup(workflow, shards, files)
        with self.assertRaisesRegex(ValueError, 'Poppler'):
            verify_poppler_setup(workflow.replace('camera)', 'camera|mixed)'), shards, files)
        files['photo.py']['resources'].append('poppler')
        with self.assertRaisesRegex(ValueError, 'Poppler'):
            verify_poppler_setup(workflow, shards, files)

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
