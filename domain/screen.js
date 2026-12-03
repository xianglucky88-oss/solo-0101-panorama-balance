import {integer} from '../core/validation.js';
export function screen(input) {
  return {width:integer(input.width,8,256,'幕宽'),height:integer(input.height,8,144,'幕高')};
}
