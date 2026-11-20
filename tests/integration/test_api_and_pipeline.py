import pytest
from collectors.collector_uhf.llrp_collector import LlrpReaderAdapter
from collectors.collector_aoa.aoa_anchor_collector import BleAoaCteAdapter
from fusion_engine.bayesian_fusion import fuse_zone_posterior


def test_llrp_optional_phase_doppler():
    adapter = LlrpReaderAdapter()
    read = adapter.normalize({"reader_id": "RDR-BAY-A", "epc": "3034257bf468d48000000001", "PeakRSSI": -61})
    assert read.epc == "3034257BF468D48000000001"
    assert read.phase_rad is None
    assert read.doppler_hz is None


def test_aoa_validation():
    adapter = BleAoaCteAdapter()
    with pytest.raises(ValueError):
        adapter.normalize({"anchor_id": "AOA-NW-01", "beacon_id": "BCN-A001"})


def test_bayesian_fusion_missing_ble_preserves_uncertainty():
    zones = [
        {"id": "Z-RCV", "x_min": 1, "y_min": 1, "x_max": 10, "y_max": 13},
        {"id": "Z-AISLE", "x_min": 11, "y_min": 10, "x_max": 35, "y_max": 16},
    ]
    post = fuse_zone_posterior(zones, {}, [], "Z-AISLE")
    assert post["Z-AISLE"] == 0.55
    assert post["Z-RCV"] == 0.45
