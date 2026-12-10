from app.domain.enums import OrderStatus as S
from app.domain.exceptions import InvalidOrderStateTransitionError

TRANSITIONS: dict[S, frozenset[S]] = {
    S.NOVA: frozenset({S.REZERVOVANA, S.ZRUSENA}),
    S.REZERVOVANA: frozenset({S.CEKA_NA_PLATBU, S.HODNOCENA}),
    S.CEKA_NA_PLATBU: frozenset({S.HODNOCENA, S.VYJIMKA, S.ZRUSENA}),
    S.HODNOCENA: frozenset({S.SCHVALENA_K_PRIPRAVE, S.CEKA_NA_OVERENI_COD, S.VYJIMKA}),
    S.CEKA_NA_OVERENI_COD: frozenset({S.SCHVALENA_K_PRIPRAVE, S.ZRUSENA}),
    S.VYJIMKA: frozenset({S.SCHVALENA_K_PRIPRAVE, S.ZRUSENA, S.V_PRIPRAVE}),
    S.SCHVALENA_K_PRIPRAVE: frozenset({S.V_PRIPRAVE}),
    S.V_PRIPRAVE: frozenset({S.VYJIMKA, S.VYCHYSTANO}),
    S.VYCHYSTANO: frozenset({S.PRIPRAVENA}),
    S.PRIPRAVENA: frozenset({S.PREDANA_DOPRAVCI}),
    S.PREDANA_DOPRAVCI: frozenset({S.DORUCENA, S.VRACENA}),
    S.VRACENA: frozenset({S.NEDORUCENA}),
    S.DORUCENA: frozenset(),
    S.NEDORUCENA: frozenset(),
    S.ZRUSENA: frozenset(),
}

TERMINAL_STATES = frozenset(state for state, targets in TRANSITIONS.items() if not targets)


class OrderStateMachine:
    @staticmethod
    def can_transition(current: S, target: S) -> bool:
        return target in TRANSITIONS[current]

    @classmethod
    def ensure(cls, current: S, target: S) -> None:
        if not cls.can_transition(current, target):
            raise InvalidOrderStateTransitionError(f"Transition {current} -> {target} is not allowed")
