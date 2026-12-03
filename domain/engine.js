import {version} from '../core/validation.js';
import {screen} from './screen.js';
import {target} from './target.js';
import {projectors} from './projector.js';
import {planGrid} from './wall-grid.js';
import {bakePanel} from './panel.js';
import {simulate} from './simulate.js';
import {residual} from './residual.js';
export function calibrate(input) {
  version(input);
  const wall=screen(input), goal=target(input.rgb,wall), devices=projectors(input.projectors);
  const grid=planGrid(wall,goal,devices);
  const panels=devices.map(p=>bakePanel(wall,p,grid[p.index]));
  const simulation=simulate(wall,devices,panels);
  return {screen:wall,target:goal,projectors:devices,panels,simulation,error:residual(goal.linear,simulation.linear,simulation.coverage)};
}
