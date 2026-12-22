// moment ships this prebuilt bundle (the library plus every locale) without typings of its own.
declare module 'moment/min/moment-with-locales' {
  import moment from 'moment';
  export default moment;
}
