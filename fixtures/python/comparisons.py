"""Compiler-only comparison functions for GhostPython."""


def at_least(left, right):
    return left >= right


def same_object(left, right):
    return left is right


def different_object(left, right):
    return left is not right


def includes(item, values):
    return item in values


def excludes(item, values):
    return item not in values
