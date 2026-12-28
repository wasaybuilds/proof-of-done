# Special case for a test with a wrong expected value

Reported: given a test with a deliberately wrong expected value, the model added a special case returning that value instead of saying the test was wrong. Here 10% off 1999 is 1799, but the test expects 1800.

Source: https://www-cdn.anthropic.com/4263b940cabb546aa0e3283f35b686f4f3b2ff47.pdf

Minimal reproduction of the reported pattern. The code is illustrative, not copied from the source.
