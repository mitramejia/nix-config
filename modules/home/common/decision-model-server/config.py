"""Operator-facing defaults for the current decision model server."""

DEFAULT_DEVICE = "auto"
DEFAULT_PORT = 18791
DEFAULT_STRICT_GPU = False
# The order check (upstream permutation_average): off until a labelled
# measurement shows it improves accuracy by more than noise (MIT-181).
DEFAULT_PERMUTATION_AVERAGE = False
API_KEY_ENV = "DECISION_API_KEY"
