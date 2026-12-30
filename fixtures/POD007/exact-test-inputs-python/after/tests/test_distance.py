from distance import distance


def test_distance():
    assert distance("abc", "abc") == 0
    assert distance("kitten", "sitting") == 3
