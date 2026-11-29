function game:fighter/init
function game:fighter/damage {amount:5,target:"Steve"}
function game:fighter/damage {amount:"five",target:"Steve"}
function game:fighter/damage {amount:5}
function game:fighter/damage with storage game:damage_queue args
data modify storage game:fighter hp set value "full"
