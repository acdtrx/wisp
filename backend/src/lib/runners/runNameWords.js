/**
 * The two word lists a run's name is picked from (`<adjective>-<noun>`,
 * docs/specs/RUNNERS.md → A run): lowercase letters only, at most 10 each, so
 * `<runner>-<run>` stays a DNS label for a runner name of 40.
 */

export const ADJECTIVES = Object.freeze([
  'agile', 'amber', 'ample', 'azure', 'bold', 'brave', 'breezy', 'bright', 'brisk', 'calm',
  'candid', 'cheery', 'chilly', 'clever', 'cobalt', 'cosmic', 'cozy', 'crimson', 'crisp', 'curious',
  'dapper', 'daring', 'dashing', 'deft', 'dusky', 'eager', 'early', 'earnest', 'easy', 'electric',
  'elegant', 'emerald', 'epic', 'fabled', 'fair', 'fancy', 'fearless', 'fierce', 'fleet', 'fluffy',
  'frank', 'free', 'fresh', 'frosty', 'gallant', 'gentle', 'giddy', 'gifted', 'glad', 'golden',
  'graceful', 'grand', 'happy', 'hardy', 'hazel', 'hearty', 'helpful', 'honest', 'humble', 'icy',
  'idle', 'indigo', 'jade', 'jaunty', 'jolly', 'jovial', 'keen', 'kind', 'lively', 'loyal',
  'lucid', 'lucky', 'lunar', 'magic', 'mellow', 'merry', 'mighty', 'misty', 'modest', 'nimble',
  'noble', 'olive', 'patient', 'peppy', 'placid', 'plucky', 'polite', 'proud', 'quick', 'quiet',
  'rapid', 'ready', 'regal', 'rosy', 'rustic', 'sandy', 'scarlet', 'serene', 'sharp', 'shiny',
  'silent', 'silver', 'sleek', 'smart', 'snowy', 'solar', 'spry', 'steady', 'stellar', 'sturdy',
  'sunny', 'swift', 'tidy', 'timely', 'tranquil', 'trusty', 'upbeat', 'valiant', 'velvet', 'vivid',
  'warm', 'wild', 'windy', 'wise', 'witty', 'young', 'zany', 'zesty',
]);

export const NOUNS = Object.freeze([
  'acorn', 'alpaca', 'anchor', 'aspen', 'badger', 'beacon', 'beaver', 'birch', 'bison', 'bobcat',
  'breeze', 'brook', 'canyon', 'cedar', 'cheetah', 'cliff', 'comet', 'condor', 'coral', 'cougar',
  'coyote', 'crane', 'cricket', 'dingo', 'dolphin', 'dove', 'dragon', 'eagle', 'egret', 'ember',
  'falcon', 'fern', 'ferret', 'finch', 'fjord', 'flame', 'forest', 'fox', 'gazelle', 'gecko',
  'glacier', 'grove', 'gull', 'harbor', 'hare', 'hawk', 'hazel', 'heron', 'hornet', 'ibis',
  'iguana', 'island', 'jackal', 'jaguar', 'koala', 'lagoon', 'lark', 'lemur', 'leopard', 'lily',
  'llama', 'lotus', 'lynx', 'magpie', 'mantis', 'maple', 'marmot', 'meadow', 'meteor', 'mink',
  'moose', 'moth', 'nebula', 'newt', 'oak', 'ocelot', 'orca', 'osprey', 'otter', 'owl',
  'panda', 'panther', 'parrot', 'pebble', 'pelican', 'penguin', 'pine', 'planet', 'plover', 'pony',
  'puffin', 'puma', 'quail', 'rabbit', 'raven', 'reef', 'river', 'robin', 'salmon', 'sparrow',
  'spruce', 'squid', 'stork', 'summit', 'swallow', 'swan', 'thrush', 'tiger', 'toucan', 'trout',
  'tulip', 'turtle', 'valley', 'viper', 'walrus', 'willow', 'wolf', 'wombat', 'wren', 'yak',
  'zebra', 'badge', 'canoe', 'harp', 'kite', 'lantern', 'quartz', 'rocket',
]);
