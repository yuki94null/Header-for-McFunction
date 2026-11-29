data get entity @e[type=minecraft:marker,tag=game.player,limit=1] data.hp
data get entity @e[type=marker,tag=game.player,limit=1] data.money
data modify entity @e[type=marker,tag=game.player,limit=1] data.hp set value 20
data modify entity @e[type=marker,tag=game.player,limit=1] data.hp set value "full"
data modify entity @e[type=marker,limit=1] data.hp set value "unknown"
